// Cloudflare Access identity for the /verify pages and /api/verify/*
// endpoints (docs/plans/claim-verification-ui.md, "access.ts"). Access
// puts a signed JWT in the Cf-Access-Jwt-Assertion header; we verify it
// against the team's published keys and then check the reviewer allowlist.
// Anything short of all of that → null, and callers answer 404.
//
// Sources: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/

export interface AccessIdentity {
  /** Trimmed and lower-cased; the reviewer identity everywhere afterwards. */
  email: string;
}

export interface AccessConfig {
  teamDomain: string;
  aud: string;
}

export interface AccessEnv {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_REVIEWER_EMAILS?: string;
  ACCESS_OPERATOR_EMAILS?: string;
  ACCESS_DEV_EMAIL?: string;
  ENVIRONMENT?: string;
}

export const JWT_HEADER = "Cf-Access-Jwt-Assertion";
const MAX_TOKEN_CHARS = 8 * 1024;
export const KEY_MAX_AGE_MS = 60 * 60 * 1000; // refresh after an hour
export const KEY_TRUST_MS = 24 * 60 * 60 * 1000; // never trust older keys
export const KEY_RETRY_MS = 60 * 1000; // at most one fetch attempt a minute
const FETCH_TIMEOUT_MS = 5000;

export function normalizeEmail(s: string): string {
  return s.trim().toLowerCase();
}

/** "a@x.org, B@x.org" → ["a@x.org", "b@x.org"]. */
export function emailList(s: string | undefined): string[] {
  return (s ?? "").split(",").map(normalizeEmail).filter(Boolean);
}

// ---------------------------------------------------------------- JWT

function b64urlToBytes(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  try {
    const bin = atob(b64 + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function decodeJsonObject(part: string): Record<string, unknown> | null {
  const bytes = b64urlToBytes(part);
  if (!bytes) return null;
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    return v as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isRsaKey(k: unknown): k is JsonWebKey & { kid: string } {
  if (typeof k !== "object" || k === null) return false;
  const o = k as Record<string, unknown>;
  return (
    o.kty === "RSA" &&
    (o.alg === undefined || o.alg === "RS256") &&
    typeof o.kid === "string" &&
    o.kid.length > 0 &&
    typeof o.n === "string" &&
    typeof o.e === "string"
  );
}

export type KeyFetcher = () => Promise<JsonWebKey[]>;

/** Splits and checks the token without touching the network; the kid the caller needs. */
export function parseToken(token: string): {
  kid: string;
  signed: string;
  sig: Uint8Array;
  payload: Record<string, unknown>;
} | null {
  if (token.length === 0 || token.length > MAX_TOKEN_CHARS) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  const header = decodeJsonObject(h);
  const payload = decodeJsonObject(p);
  const sig = b64urlToBytes(s);
  if (!header || !payload || !sig || sig.length === 0) return null;
  if (header.alg !== "RS256") return null;
  if (typeof header.kid !== "string" || !header.kid) return null;
  return { kid: header.kid, signed: `${h}.${p}`, sig, payload };
}

function claimsValid(
  payload: Record<string, unknown>,
  cfg: AccessConfig,
  now: number,
): string | null {
  if (payload.iss !== `https://${cfg.teamDomain}`) return null;
  const aud = payload.aud;
  const audOk =
    aud === cfg.aud ||
    (Array.isArray(aud) &&
      aud.every((a) => typeof a === "string") &&
      aud.includes(cfg.aud));
  if (!audOk) return null;
  const exp = payload.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp * 1000 <= now)
    return null;
  const nbf = payload.nbf;
  if (nbf !== undefined) {
    if (typeof nbf !== "number" || !Number.isFinite(nbf)) return null;
    if (nbf * 1000 > now + 60_000) return null;
  }
  if (typeof payload.email !== "string") return null;
  const email = normalizeEmail(payload.email);
  return email ? email : null;
}

/**
 * Verify a Cloudflare Access JWT. `keys` must already contain the kid (the
 * cache below handles refreshes). Null for any failure.
 */
export async function verifyAccessJwt(
  token: string,
  cfg: AccessConfig,
  keys: readonly JsonWebKey[],
  now: number,
): Promise<AccessIdentity | null> {
  const t = parseToken(token);
  if (!t) return null;
  const jwk = keys.find((k) => isRsaKey(k) && k.kid === t.kid);
  if (!jwk) return null;
  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      t.sig as BufferSource,
      new TextEncoder().encode(t.signed),
    );
  } catch {
    return null;
  }
  if (!ok) return null;
  const email = claimsValid(t.payload, cfg, now);
  return email ? { email } : null;
}

// ---------------------------------------------------------------- key cache

interface CacheEntry {
  keys: JsonWebKey[];
  fetchedAt: number; // last validated 2xx; 0 = never
  attemptedAt: number; // set before any attempt, success or not
  inflight?: Promise<void>;
}

const cache = new Map<string, CacheEntry>();

/** Test hook. */
export function resetKeyCache(): void {
  cache.clear();
}

export async function fetchKeysFromCloudflare(
  teamDomain: string,
): Promise<JsonWebKey[]> {
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`certs ${res.status}`);
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null) throw new Error("certs shape");
  const keys = (body as { keys?: unknown }).keys;
  if (!Array.isArray(keys)) throw new Error("certs shape");
  const good = keys.filter(isRsaKey);
  if (!good.length) throw new Error("certs empty");
  return good;
}

/**
 * Keys for a team, refreshed per the cache rules in the plan: at most one
 * attempt a minute per isolate, whatever the trigger; concurrent callers
 * share one fetch; keys older than a day are not trusted.
 */
export async function cachedKeys(
  teamDomain: string,
  wantKid: string,
  now: number,
  fetcher: KeyFetcher,
): Promise<JsonWebKey[]> {
  let e = cache.get(teamDomain);
  if (!e) {
    e = { keys: [], fetchedAt: 0, attemptedAt: 0 };
    cache.set(teamDomain, e);
  }
  const entry = e;
  const known = entry.keys.some((k) => (k as { kid?: string }).kid === wantKid);
  const stale = now - entry.fetchedAt > KEY_MAX_AGE_MS;
  const mayAttempt = now - entry.attemptedAt >= KEY_RETRY_MS;
  if ((stale || !known) && mayAttempt && !entry.inflight) {
    entry.attemptedAt = now;
    entry.inflight = fetcher()
      .then((keys) => {
        entry.keys = keys;
        entry.fetchedAt = now;
      })
      .catch((e: unknown) => {
        // Visible in the Worker log; if Cloudflare changes the certs
        // response shape every reviewer gets a 404 until this is fixed.
        console.log(
          JSON.stringify({
            route: "verify/access",
            outcome: "keys_fetch_failed",
            detail: e instanceof Error ? e.message : "unknown",
          }),
        );
      })
      .finally(() => {
        entry.inflight = undefined;
      });
  }
  if (entry.inflight) await entry.inflight;
  if (entry.fetchedAt === 0 || now - entry.fetchedAt > KEY_TRUST_MS) return [];
  return entry.keys;
}

// ---------------------------------------------------------------- identify

export interface IdentifyDeps {
  now?: number;
  fetcher?: KeyFetcher;
}

/**
 * The one authorization function every /verify page and endpoint calls.
 * Header → verified JWT → normalized email → ACCESS_REVIEWER_EMAILS.
 * The development bypass (ACCESS_DEV_EMAIL, only when ENVIRONMENT is
 * "development") still has to pass the allowlist.
 */
export async function identify(
  request: Request,
  env: AccessEnv,
  deps: IdentifyDeps = {},
): Promise<AccessIdentity | null> {
  const reviewers = emailList(env.ACCESS_REVIEWER_EMAILS);
  if (!reviewers.length) return null;
  const allowed = (email: string) =>
    reviewers.includes(email) ? { email } : null;

  if (env.ENVIRONMENT === "development" && env.ACCESS_DEV_EMAIL) {
    return allowed(normalizeEmail(env.ACCESS_DEV_EMAIL));
  }
  const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.ACCESS_AUD?.trim();
  if (!teamDomain || !aud || !/^[a-z0-9.-]+$/i.test(teamDomain)) return null;
  const token = request.headers.get(JWT_HEADER);
  if (!token) return null;
  const parsed = parseToken(token);
  if (!parsed) return null;
  const now = deps.now ?? Date.now();
  const keys = await cachedKeys(
    teamDomain,
    parsed.kid,
    now,
    deps.fetcher ?? (() => fetchKeysFromCloudflare(teamDomain)),
  );
  const id = await verifyAccessJwt(token, { teamDomain, aud }, keys, now);
  return id ? allowed(id.email) : null;
}

export function isOperator(id: AccessIdentity, env: AccessEnv): boolean {
  return emailList(env.ACCESS_OPERATOR_EMAILS).includes(id.email);
}

import { describe, it, expect, beforeEach } from "vitest";
import {
  cachedKeys,
  emailList,
  fetchKeysFromCloudflare,
  identify,
  KEY_MAX_AGE_MS,
  KEY_RETRY_MS,
  KEY_TRUST_MS,
  parseToken,
  resetKeyCache,
  verifyAccessJwt,
  type AccessConfig,
} from "./access";

const TEAM = "wcec.cloudflareaccess.com";
const AUD = "aud-tag-1234";
const CFG: AccessConfig = { teamDomain: TEAM, aud: AUD };
const NOW = Date.parse("2026-12-17T20:00:00Z");

const b64url = (bytes: Uint8Array | string) => {
  const bin =
    typeof bytes === "string"
      ? bytes
      : String.fromCharCode(...Array.from(bytes));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

interface Signer {
  jwk: JsonWebKey & { kid: string };
  sign(
    payload: Record<string, unknown>,
    header?: Record<string, unknown>,
  ): Promise<string>;
}

async function makeSigner(kid: string): Promise<Signer> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pub = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey,
  )) as JsonWebKey;
  const jwk = {
    kty: "RSA",
    alg: "RS256",
    kid,
    n: pub.n,
    e: pub.e,
  } as JsonWebKey & {
    kid: string;
  };
  return {
    jwk,
    async sign(payload, header = { alg: "RS256", kid }) {
      const h = b64url(
        new TextEncoder()
          .encode(JSON.stringify(header))
          .reduce((s, b) => s + String.fromCharCode(b), ""),
      );
      const p = b64url(
        new TextEncoder()
          .encode(JSON.stringify(payload))
          .reduce((s, b) => s + String.fromCharCode(b), ""),
      );
      const sig = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        pair.privateKey,
        new TextEncoder().encode(`${h}.${p}`),
      );
      return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
    },
  };
}

const good = (over: Record<string, unknown> = {}) => ({
  iss: `https://${TEAM}`,
  aud: AUD,
  exp: Math.floor(NOW / 1000) + 600,
  nbf: Math.floor(NOW / 1000) - 10,
  email: "Volunteer@Example.org",
  ...over,
});

let signer: Signer;
beforeEach(async () => {
  resetKeyCache();
  signer ??= await makeSigner("kid-a");
});

describe("verifyAccessJwt", () => {
  it("accepts a good token and normalizes the email", async () => {
    const t = await signer.sign(good());
    expect(await verifyAccessJwt(t, CFG, [signer.jwk], NOW)).toEqual({
      email: "volunteer@example.org",
    });
  });

  it("accepts aud as an array containing the tag", async () => {
    const t = await signer.sign(good({ aud: ["other", AUD] }));
    expect(await verifyAccessJwt(t, CFG, [signer.jwk], NOW)).not.toBeNull();
  });

  it.each([
    ["wrong aud", good({ aud: "nope" })],
    ["aud substring", good({ aud: `${AUD}-longer` })],
    ["aud array of non-strings", good({ aud: [1, AUD] })],
    ["wrong iss", good({ iss: "https://evil.cloudflareaccess.com" })],
    ["expired", good({ exp: Math.floor(NOW / 1000) - 1 })],
    ["exp as string", good({ exp: String(Math.floor(NOW / 1000) + 600) })],
    ["nbf in future", good({ nbf: Math.floor(NOW / 1000) + 600 })],
    ["nbf as string", good({ nbf: "0" })],
    ["missing email", good({ email: undefined })],
    ["blank email", good({ email: "   " })],
  ])("rejects %s", async (_label, payload) => {
    const t = await signer.sign(payload);
    expect(await verifyAccessJwt(t, CFG, [signer.jwk], NOW)).toBeNull();
  });

  it("rejects an unknown kid, alg none, and a tampered payload", async () => {
    const other = await makeSigner("kid-b");
    const t = await other.sign(good());
    expect(await verifyAccessJwt(t, CFG, [signer.jwk], NOW)).toBeNull();

    const none = await signer.sign(good(), { alg: "none", kid: "kid-a" });
    expect(await verifyAccessJwt(none, CFG, [signer.jwk], NOW)).toBeNull();

    const [h, , s] = (await signer.sign(good())).split(".");
    const p2 = b64url(JSON.stringify(good({ email: "attacker@example.org" })));
    expect(
      await verifyAccessJwt(`${h}.${p2}.${s}`, CFG, [signer.jwk], NOW),
    ).toBeNull();
  });

  it("rejects malformed tokens without throwing", () => {
    expect(parseToken("")).toBeNull();
    expect(parseToken("a.b")).toBeNull();
    expect(parseToken("a.b.c.d")).toBeNull();
    expect(parseToken("!!.!!.!!")).toBeNull();
    expect(parseToken("x".repeat(9000))).toBeNull();
  });
});

describe("cachedKeys", () => {
  it("fetches once for concurrent callers and serves from cache", async () => {
    let fetches = 0;
    const fetcher = async () => {
      fetches++;
      return [signer.jwk];
    };
    const r = await Promise.all([
      cachedKeys(TEAM, "kid-a", NOW, fetcher),
      cachedKeys(TEAM, "kid-a", NOW, fetcher),
      cachedKeys(TEAM, "kid-a", NOW, fetcher),
    ]);
    expect(fetches).toBe(1);
    expect(r[0]).toHaveLength(1);
    await cachedKeys(TEAM, "kid-a", NOW + 1000, fetcher);
    expect(fetches).toBe(1);
  });

  it("refreshes for an unknown kid at most once a minute", async () => {
    let fetches = 0;
    const fetcher = async () => {
      fetches++;
      return [signer.jwk];
    };
    await cachedKeys(TEAM, "kid-a", NOW, fetcher);
    for (let i = 0; i < 20; i++) {
      await cachedKeys(TEAM, `random-${i}`, NOW + i * 1000, fetcher);
    }
    expect(fetches).toBe(1);
    await cachedKeys(TEAM, "random-x", NOW + KEY_RETRY_MS, fetcher);
    expect(fetches).toBe(2);
  });

  it("keeps the old keys when a refresh fails, retries once a minute, and distrusts keys after a day", async () => {
    let fail = false;
    let fetches = 0;
    const fetcher = async () => {
      fetches++;
      if (fail) throw new Error("520");
      return [signer.jwk];
    };
    await cachedKeys(TEAM, "kid-a", NOW, fetcher);
    fail = true;
    const later = NOW + KEY_MAX_AGE_MS + 1;
    for (let i = 0; i < 10; i++) {
      const keys = await cachedKeys(TEAM, "kid-a", later + i * 1000, fetcher);
      expect(keys).toHaveLength(1); // still served
    }
    expect(fetches).toBe(2); // one retry, not ten
    const dayLater = NOW + KEY_TRUST_MS + 1;
    expect(await cachedKeys(TEAM, "kid-a", dayLater, fetcher)).toEqual([]);
  });
});

describe("fetchKeysFromCloudflare", () => {
  const withFetch = async (
    impl: () => Promise<Response>,
    run: () => Promise<unknown>,
  ) => {
    const real = globalThis.fetch;
    globalThis.fetch = impl as typeof fetch;
    try {
      return await run();
    } finally {
      globalThis.fetch = real;
    }
  };
  // Shape of a real response: a `keys` JWKS array plus `public_certs` (PEM), which is ignored.
  const certs = (keys: unknown) =>
    new Response(
      JSON.stringify({
        keys,
        public_cert: { kid: "kid-a", cert: "-----BEGIN CERTIFICATE-----" },
        public_certs: [{ kid: "kid-a", cert: "-----BEGIN CERTIFICATE-----" }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  it("reads the keys array and ignores public_certs", async () => {
    const keys = (await withFetch(
      async () => certs([signer.jwk, { kty: "oct", kid: "x" }]),
      () => fetchKeysFromCloudflare(TEAM),
    )) as JsonWebKey[];
    expect(keys).toHaveLength(1);
    expect((keys[0] as { kid: string }).kid).toBe("kid-a");
  });

  it("throws on non-2xx, non-JSON, missing keys, and no usable key", async () => {
    await expect(
      withFetch(
        async () => new Response("x", { status: 520 }),
        () => fetchKeysFromCloudflare(TEAM),
      ),
    ).rejects.toThrow(/520/);
    await expect(
      withFetch(
        async () => new Response("not json", { status: 200 }),
        () => fetchKeysFromCloudflare(TEAM),
      ),
    ).rejects.toThrow();
    await expect(
      withFetch(
        async () =>
          new Response(JSON.stringify({ public_certs: [] }), { status: 200 }),
        () => fetchKeysFromCloudflare(TEAM),
      ),
    ).rejects.toThrow(/shape/);
    await expect(
      withFetch(
        async () => certs([{ kty: "EC", kid: "e" }]),
        () => fetchKeysFromCloudflare(TEAM),
      ),
    ).rejects.toThrow(/empty/);
  });

  it("a key rotation is picked up: unknown kid becomes usable after the refresh", async () => {
    const other = await makeSigner("kid-rotated");
    let served = [signer.jwk];
    const fetcher = async () => served;
    await cachedKeys(TEAM, "kid-a", NOW, fetcher);
    served = [signer.jwk, other.jwk];
    const keys = await cachedKeys(
      TEAM,
      "kid-rotated",
      NOW + KEY_RETRY_MS,
      fetcher,
    );
    expect(keys.map((k) => (k as { kid: string }).kid)).toContain(
      "kid-rotated",
    );
  });
});

describe("identify", () => {
  const env = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ACCESS_REVIEWER_EMAILS: " Volunteer@example.org ,second@example.org",
    ENVIRONMENT: "preview",
  };
  const req = (token?: string) =>
    new Request("https://x.pages.dev/verify", {
      headers: token ? { "Cf-Access-Jwt-Assertion": token } : {},
    });
  const fetcher = async () => [signer.jwk];

  it("identifies a listed reviewer", async () => {
    const t = await signer.sign(good());
    expect(await identify(req(t), env, { now: NOW, fetcher })).toEqual({
      email: "volunteer@example.org",
    });
  });

  it("refuses an authenticated account that is not listed", async () => {
    const t = await signer.sign(good({ email: "member@example.org" }));
    expect(await identify(req(t), env, { now: NOW, fetcher })).toBeNull();
  });

  it("refuses when configuration or the header is missing", async () => {
    const t = await signer.sign(good());
    expect(await identify(req(), env, { now: NOW, fetcher })).toBeNull();
    expect(
      await identify(
        req(t),
        { ...env, ACCESS_AUD: undefined },
        { now: NOW, fetcher },
      ),
    ).toBeNull();
    expect(
      await identify(
        req(t),
        { ...env, ACCESS_REVIEWER_EMAILS: "" },
        { now: NOW, fetcher },
      ),
    ).toBeNull();
  });

  it("allows the dev bypass only in development and only for a listed email", async () => {
    const dev = { ...env, ACCESS_DEV_EMAIL: "Second@Example.org" };
    expect(
      await identify(
        req(),
        { ...dev, ENVIRONMENT: "development" },
        { fetcher },
      ),
    ).toEqual({ email: "second@example.org" });
    expect(await identify(req(), dev, { fetcher })).toBeNull(); // preview
    expect(
      await identify(
        req(),
        { ...dev, ENVIRONMENT: "development", ACCESS_DEV_EMAIL: "x@y.z" },
        { fetcher },
      ),
    ).toBeNull();
  });

  it("parses allowlists with spaces and mixed case", () => {
    expect(emailList(" A@x.org, b@X.org ,, ")).toEqual(["a@x.org", "b@x.org"]);
    expect(emailList(undefined)).toEqual([]);
  });
});

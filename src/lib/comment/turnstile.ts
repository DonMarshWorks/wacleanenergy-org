// Cloudflare Turnstile server-side validation (siteverify).

import { TURNSTILE_TEST_SECRETS } from "./guards";
import type { EnvKind } from "./types";

export const SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileCheck {
  token: string;
  secret: string;
  ip: string | null;
  idempotencyKey: string;
  expectedAction: string;
  kind: EnvKind;
  hostnames: string[];
  previewHostnameSuffix: string;
  fetchImpl?: typeof fetch;
}

export type TurnstileResult = { ok: true } | { ok: false; reason: string };

export function hostnameAllowed(
  hostname: string | undefined,
  kind: EnvKind,
  hostnames: string[],
  previewSuffix: string,
): boolean {
  if (!hostname) return false;
  if (kind === "production") return hostnames.includes(hostname);
  if (kind === "preview") return hostname.endsWith(previewSuffix);
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostnames.includes(hostname)
  );
}

export async function verifyTurnstile(
  c: TurnstileCheck,
): Promise<TurnstileResult> {
  if (!c.token || c.token.length > 2048)
    return { ok: false, reason: "missing token" };
  const form = new FormData();
  form.append("secret", c.secret);
  form.append("response", c.token);
  if (c.ip) form.append("remoteip", c.ip);
  form.append("idempotency_key", c.idempotencyKey);

  let data: {
    success?: boolean;
    hostname?: string;
    action?: string;
    "error-codes"?: string[];
  };
  try {
    const res = await (c.fetchImpl ?? fetch)(SITEVERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, reason: `siteverify ${res.status}` };
    data = await res.json();
  } catch {
    return { ok: false, reason: "siteverify unreachable" }; // fail closed
  }
  if (data.success !== true) {
    return {
      ok: false,
      reason: `rejected ${(data["error-codes"] ?? []).join(",")}`,
    };
  }
  // Test secrets return hostname "example.com" and no action; the guards
  // only allow them in local development.
  if (TURNSTILE_TEST_SECRETS.has(c.secret)) return { ok: true };
  if (
    !hostnameAllowed(
      data.hostname,
      c.kind,
      c.hostnames,
      c.previewHostnameSuffix,
    )
  ) {
    return { ok: false, reason: "hostname" };
  }
  if (data.action !== c.expectedAction) return { ok: false, reason: "action" };
  return { ok: true };
}

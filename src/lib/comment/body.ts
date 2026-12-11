// Request hygiene for POST endpoints: same-origin, JSON content type, and
// a byte cap enforced while reading (Content-Length isn't trusted).

export type BodyResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 403 | 405 | 413 | 415 | 400; code: string };

export async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<BodyResult> {
  if (request.method !== "POST")
    return { ok: false, status: 405, code: "method" };
  const origin = request.headers.get("Origin");
  if (!origin || origin !== new URL(request.url).origin) {
    return { ok: false, status: 403, code: "origin" };
  }
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) {
    return { ok: false, status: 415, code: "content_type" };
  }
  if (!request.body) return { ok: false, status: 400, code: "empty" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false, status: 413, code: "too_large" };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return {
      ok: true,
      value: JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      ),
    };
  } catch {
    return { ok: false, status: 400, code: "json" };
  }
}

/** Client IP as Cloudflare reports it. */
export function clientIp(request: Request): string | null {
  return request.headers.get("CF-Connecting-IP");
}

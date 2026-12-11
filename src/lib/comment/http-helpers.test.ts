// Tests for the small request/response helpers: guards, Turnstile, body
// reader, NDJSON stream, email links, revision diff, event parsing.

import { describe, it, expect } from "vitest";
import { checkEnvironment, environmentOf } from "./guards";
import { hostnameAllowed, verifyTurnstile } from "./turnstile";
import { readJsonBody } from "./body";
import { ndjsonStream } from "./http";
import { emailLinks, gmailUrl, mailtoUrl, outlookUrl } from "./email";
import { personSentences } from "./revision-diff";
import { parseEventBody, tokenMatches } from "./events";

const TEST_SECRET = "1x0000000000000000000000000000000AA";
const secrets = {
  ANTHROPIC_API_KEY: "k",
  TURNSTILE_SECRET_KEY: "real-secret",
  RATE_LIMIT_SECRET: "r",
};

describe("guards", () => {
  it("treats a missing or unknown ENVIRONMENT as production", () => {
    expect(environmentOf({})).toBe("production");
    expect(environmentOf({ ENVIRONMENT: "Preview" })).toBe("production");
  });

  it("production refuses before launch, preview claims, test secrets, missing secrets", () => {
    expect(checkEnvironment({ ...secrets }, false)).toMatchObject({
      ok: false,
      code: "not_open",
    });
    expect(
      checkEnvironment({ ...secrets, CLAIM_MODE: "preview" }, true),
    ).toMatchObject({ ok: false });
    expect(
      checkEnvironment({ ...secrets, TURNSTILE_SECRET_KEY: TEST_SECRET }, true),
    ).toMatchObject({ ok: false });
    expect(
      checkEnvironment({ ...secrets, ANTHROPIC_API_KEY: "" }, true),
    ).toMatchObject({ ok: false });
    expect(checkEnvironment({ ...secrets }, true)).toMatchObject({
      ok: true,
      claimMode: "verified",
    });
  });

  it("preview may use draft claims but never a test Turnstile secret", () => {
    expect(
      checkEnvironment(
        { ...secrets, ENVIRONMENT: "preview", CLAIM_MODE: "preview" },
        false,
      ),
    ).toMatchObject({
      ok: true,
      claimMode: "preview",
    });
    expect(
      checkEnvironment(
        {
          ...secrets,
          ENVIRONMENT: "preview",
          TURNSTILE_SECRET_KEY: TEST_SECRET,
        },
        false,
      ),
    ).toMatchObject({ ok: false });
    expect(
      checkEnvironment(
        {
          ...secrets,
          ENVIRONMENT: "development",
          TURNSTILE_SECRET_KEY: TEST_SECRET,
        },
        false,
      ),
    ).toMatchObject({ ok: true });
  });
});

describe("turnstile", () => {
  const reply = (body: object) =>
    (async () => Response.json(body)) as unknown as typeof fetch;
  const base = {
    token: "t",
    secret: "real-secret",
    ip: "1.2.3.4",
    idempotencyKey: "id",
    expectedAction: "draft",
    kind: "production" as const,
    hostnames: ["wacleanenergy.org"],
    previewHostnameSuffix: ".wacleanenergy-org.pages.dev",
  };

  it("accepts a matching hostname and action", async () => {
    const r = await verifyTurnstile({
      ...base,
      fetchImpl: reply({
        success: true,
        hostname: "wacleanenergy.org",
        action: "draft",
      }),
    });
    expect(r.ok).toBe(true);
  });

  it("rejects wrong hostname, wrong action, failure, and outages (fail closed)", async () => {
    const check = (fetchImpl: typeof fetch) =>
      verifyTurnstile({ ...base, fetchImpl }).then((r) => r.ok);
    expect(
      await check(
        reply({ success: true, hostname: "evil.example", action: "draft" }),
      ),
    ).toBe(false);
    expect(
      await check(
        reply({
          success: true,
          hostname: "wacleanenergy.org",
          action: "other",
        }),
      ),
    ).toBe(false);
    expect(
      await check(
        reply({ success: false, "error-codes": ["invalid-input-response"] }),
      ),
    ).toBe(false);
    expect(
      await check((async () => {
        throw new Error("down");
      }) as unknown as typeof fetch),
    ).toBe(false);
  });

  it("matches preview hostnames by suffix only in preview", () => {
    expect(
      hostnameAllowed(
        "abc.wacleanenergy-org.pages.dev",
        "preview",
        [],
        ".wacleanenergy-org.pages.dev",
      ),
    ).toBe(true);
    expect(
      hostnameAllowed(
        "abc.wacleanenergy-org.pages.dev",
        "production",
        ["wacleanenergy.org"],
        ".wacleanenergy-org.pages.dev",
      ),
    ).toBe(false);
  });
});

describe("readJsonBody", () => {
  const req = (body: BodyInit, headers: Record<string, string> = {}) =>
    new Request("https://wacleanenergy.org/api/comment/draft", {
      method: "POST",
      body,
      headers: {
        Origin: "https://wacleanenergy.org",
        "Content-Type": "application/json",
        ...headers,
      },
    });

  it("reads JSON from the same origin", async () => {
    expect(await readJsonBody(req('{"a":"é"}'), 100)).toEqual({
      ok: true,
      value: { a: "é" },
    });
  });

  it("refuses other origins and content types", async () => {
    expect(
      await readJsonBody(req("{}", { Origin: "https://evil.example" }), 100),
    ).toMatchObject({ status: 403 });
    expect(
      await readJsonBody(req("{}", { "Content-Type": "text/plain" }), 100),
    ).toMatchObject({ status: 415 });
  });

  it("caps the body while streaming, whatever Content-Length says", async () => {
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < 10; i++)
          c.enqueue(new TextEncoder().encode("x".repeat(50)));
        c.close();
      },
    });
    const r = new Request("https://wacleanenergy.org/x", {
      method: "POST",
      body: stream,
      headers: {
        Origin: "https://wacleanenergy.org",
        "Content-Type": "application/json",
      },
      duplex: "half",
    } as RequestInit);
    expect(await readJsonBody(r, 200)).toMatchObject({ status: 413 });
  });

  it("counts multibyte characters by bytes", async () => {
    expect(await readJsonBody(req(`"${"é".repeat(60)}"`), 100)).toMatchObject({
      status: 413,
    });
  });
});

describe("ndjsonStream", () => {
  it("sends heartbeats then exactly one result line", async () => {
    const res = ndjsonStream(
      async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { type: "result", value: 1 };
      },
      { heartbeatMs: 10 },
    );
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({ type: "working" });
    expect(lines.at(-1)).toEqual({ type: "result", value: 1 });
    expect(lines.filter((l) => l.type !== "working")).toHaveLength(1);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("turns a thrown error into an error line", async () => {
    const res = ndjsonStream(async () => {
      throw new Error("boom");
    });
    const last = JSON.parse((await res.text()).trim().split("\n").at(-1)!);
    expect(last).toMatchObject({ type: "error", status: 500 });
  });

  it("stops writing when the reader cancels, and still finishes the work", async () => {
    let finished = false;
    const res = ndjsonStream(
      async () => {
        await new Promise((r) => setTimeout(r, 40));
        finished = true;
        return { type: "result", value: 1 };
      },
      { heartbeatMs: 5 },
    );
    const reader = res.body!.getReader();
    await reader.read(); // first heartbeat
    await reader.cancel();
    // Heartbeats and the final line would throw on a cancelled stream; any
    // uncaught error fails this test run.
    await new Promise((r) => setTimeout(r, 80));
    expect(finished).toBe(true);
  });

  it("registers the work with waitUntil", async () => {
    const registered: Promise<unknown>[] = [];
    const res = ndjsonStream(async () => ({ type: "result", value: 2 }), {
      waitUntil: (p) => registered.push(p),
    });
    await res.text();
    expect(registered).toHaveLength(1);
    await expect(registered[0]).resolves.toEqual({ type: "result", value: 2 });
  });

  it("gives waitUntil a promise that never rejects", async () => {
    const registered: Promise<unknown>[] = [];
    const res = ndjsonStream(
      async () => {
        throw new Error("boom");
      },
      { waitUntil: (p) => registered.push(p) },
    );
    await res.text();
    await expect(registered[0]).resolves.toBeUndefined();
  });
});

describe("email links", () => {
  const p = {
    to: ["isp@pse.com"],
    cc: ["comments@utc.wa.gov"],
    subject:
      "Comment on PSE 2027 Draft Integrated System Plan - Docket U-240841",
    body: "Line one & more\nLine two",
  };

  it("builds mailto with CRLF line breaks and raw addresses", () => {
    const u = mailtoUrl(p, true);
    expect(
      u.startsWith(
        "mailto:isp@pse.com?cc=comments%40utc.wa.gov&subject=Comment%20on",
      ),
    ).toBe(true);
    expect(u).toContain("body=Line%20one%20%26%20more%0D%0ALine%20two");
  });

  it("builds Gmail and Outlook.com compose URLs", () => {
    expect(gmailUrl(p, true)).toMatch(
      /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1&to=isp%40pse\.com&cc=.*&su=.*&body=Line/,
    );
    expect(outlookUrl(p, false)).toMatch(
      /^https:\/\/outlook\.live\.com\/mail\/0\/deeplink\/compose\?to=.*&subject=[^&]*$/,
    );
  });

  it("drops the body when the URL would be too long", () => {
    const long = { ...p, body: "x".repeat(3000) };
    const l = emailLinks(long, {
      mailtoMaxChars: 1900,
      webComposeMaxChars: 2000,
    });
    expect(l.mailto.withBody).toBe(false);
    expect(l.mailto.url).not.toContain("body=");
    const short = emailLinks(p, {
      mailtoMaxChars: 1900,
      webComposeMaxChars: 2000,
    });
    expect(short.gmail.withBody).toBe(true);
  });
});

describe("personSentences", () => {
  it("finds sentences the person added or changed", () => {
    const orig = "To PSE:\n\nI live in Kent. My bill went up. Please act.";
    const cur =
      "To PSE:\n\nI live in Kent, near the river. My bill went up. I have two kids. Please act.";
    expect(personSentences(orig, cur)).toEqual([
      "I live in Kent, near the river.",
      "I have two kids.",
    ]);
  });
});

describe("events", () => {
  const id = "0b9f9f3e-7c1f-4c1e-9a49-2b4a5d9c1f00";
  it("accepts only browser events with a draft id", () => {
    expect(parseEventBody({ draftId: id, event: "send_gmail" })).toEqual({
      draftId: id,
      event: "send_gmail",
    });
    expect(parseEventBody({ draftId: id, event: "draft" })).toBeNull();
    expect(parseEventBody({ draftId: id, event: "cents_reserved" })).toBeNull();
    expect(parseEventBody({ draftId: "x", event: "send_gmail" })).toBeNull();
    expect(
      parseEventBody({ draftId: id, event: "send_gmail", n: 5 }),
    ).toBeNull();
  });

  it("compares stats tokens exactly", () => {
    expect(tokenMatches("abcdefghijklmnop", "abcdefghijklmnop")).toBe(true);
    expect(tokenMatches("abcdefghijklmnoq", "abcdefghijklmnop")).toBe(false);
    expect(tokenMatches("abc", "abcdefghijklmnop")).toBe(false);
  });
});

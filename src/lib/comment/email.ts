// Email links built from the letter as currently edited. Shared by the
// browser (send buttons) and tests. Nothing is ever sent by the server.

export interface EmailParts {
  to: string[];
  cc: string[];
  subject: string;
  body: string;
}

const enc = encodeURIComponent;

/** RFC 6068: line breaks in a mailto body are CRLF. */
export function mailtoUrl(p: EmailParts, includeBody: boolean): string {
  const params = [
    p.cc.length ? `cc=${enc(p.cc.join(","))}` : "",
    `subject=${enc(p.subject)}`,
    includeBody ? `body=${enc(p.body.replace(/\r?\n/g, "\r\n"))}` : "",
  ].filter(Boolean);
  // Addresses stay unencoded: some desktop clients don't decode %40.
  return `mailto:${p.to.join(",")}?${params.join("&")}`;
}

export function gmailUrl(p: EmailParts, includeBody: boolean): string {
  const params = [
    "view=cm",
    "fs=1",
    `to=${enc(p.to.join(","))}`,
    p.cc.length ? `cc=${enc(p.cc.join(","))}` : "",
    `su=${enc(p.subject)}`,
    includeBody ? `body=${enc(p.body)}` : "",
  ].filter(Boolean);
  return `https://mail.google.com/mail/?${params.join("&")}`;
}

export function outlookUrl(p: EmailParts, includeBody: boolean): string {
  const params = [
    `to=${enc(p.to.join(","))}`,
    p.cc.length ? `cc=${enc(p.cc.join(","))}` : "",
    `subject=${enc(p.subject)}`,
    includeBody ? `body=${enc(p.body)}` : "",
  ].filter(Boolean);
  return `https://outlook.live.com/mail/0/deeplink/compose?${params.join("&")}`;
}

export interface EmailLink {
  /** URL with the body if it fits, otherwise without. */
  url: string;
  /** True when the body is in the URL; false = copy first, then open. */
  withBody: boolean;
  /** Always the no-body URL (for the "Open … →" fallback link). */
  noBodyUrl: string;
}

export function emailLinks(
  p: EmailParts,
  limits: { mailtoMaxChars: number; webComposeMaxChars: number },
): { mailto: EmailLink; gmail: EmailLink; outlook: EmailLink } {
  const pick = (
    build: (p: EmailParts, b: boolean) => string,
    max: number,
  ): EmailLink => {
    const full = build(p, true);
    const noBodyUrl = build(p, false);
    return full.length <= max
      ? { url: full, withBody: true, noBodyUrl }
      : { url: noBodyUrl, withBody: false, noBodyUrl };
  };
  return {
    mailto: pick(mailtoUrl, limits.mailtoMaxChars),
    gmail: pick(gmailUrl, limits.webComposeMaxChars),
    outlook: pick(outlookUrl, limits.webComposeMaxChars),
  };
}

export function subjectFor(template: string, docket: string): string {
  return template.replaceAll("{docket}", docket);
}

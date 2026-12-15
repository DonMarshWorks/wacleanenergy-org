// Browser side of the comment assistant (src/pages/comment.astro).
// Five steps, state mirrored to sessionStorage (this tab only) so a phone
// switching to the mail app and back keeps the draft. Nothing is sent
// anywhere except /api/comment/* and, when the person clicks, their own
// email app or webmail.

import { emailLinks, type EmailLink } from "../lib/comment/email";
import { flagView } from "../lib/comment/flag-messages";
import {
  toggleDisclosure,
  wordCount,
  extractBody,
} from "../lib/comment/letter";
import type {
  BrowserEvent,
  ClaimUsed,
  DraftResult,
  Flag,
} from "../lib/comment/types";

// ---------------------------------------------------------------- config

interface Config {
  siteKey: string;
  to: string[];
  cc: string[];
  wcecCcAddress: string | null;
  subject: string;
  disclosureLine: string;
  limits: {
    mailtoMaxChars: number;
    webComposeMaxChars: number;
    maxThemes: number;
  };
  interviewLimits: { concernsMin: number };
}

interface Turnstile {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  execute(idOrEl: string | HTMLElement): void;
  reset(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const STEPS = ["about", "story", "drafting", "review", "thanks"] as const;
type Step = (typeof STEPS)[number];

interface State {
  step: Step;
  interview: Record<string, unknown> | null;
  draftId: string | null;
  originalText: string;
  currentText: string;
  flags: Flag[];
  claimsUsed: ClaimUsed[];
  words: number;
  maxWords: number;
  overLimit: boolean;
  preview: boolean;
  revisionUsed: boolean;
  includeDisclosure: boolean;
  confirmed: boolean;
  sent: boolean;
}

const STORAGE_KEY = "wcec-comment-tool-v1";

function blankState(): State {
  return {
    step: "about",
    interview: null,
    draftId: null,
    originalText: "",
    currentText: "",
    flags: [],
    claimsUsed: [],
    words: 0,
    maxWords: 0,
    overLimit: false,
    preview: false,
    revisionUsed: false,
    includeDisclosure: true,
    confirmed: false,
    sent: false,
  };
}

function init(root: HTMLElement) {
  const config = JSON.parse(root.dataset.config ?? "{}") as Config;
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) =>
    root.querySelector<T>(sel)!;
  const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => [
    ...root.querySelectorAll<T>(sel),
  ];

  let state = load();
  let suppressUnloadWarning = false;

  // ---------------------------------------------------------------- storage

  function load(): State {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const s = { ...blankState(), ...(JSON.parse(raw) as Partial<State>) };
        // Saved by an older or broken copy of this page: start over.
        if (!STEPS.includes(s.step)) return blankState();
        // A reload mid-draft can't resume the request: go back to the form.
        if (s.step === "drafting") s.step = "story";
        return s;
      }
    } catch {
      /* storage unavailable: start fresh */
    }
    return blankState();
  }
  function save() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* private mode etc. */
    }
  }
  function clear() {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------- steps

  const status = $("#status");
  function announce(msg: string) {
    status.textContent = "";
    window.setTimeout(() => (status.textContent = msg), 50);
  }

  function show(step: Step, focus = true) {
    state.step = step;
    save();
    for (const el of $$("[data-step]")) el.hidden = el.dataset.step !== step;
    if (step === "review") renderReview();
    if (focus) {
      const h = root.querySelector<HTMLElement>(`[data-step="${step}"] h1`);
      h?.focus();
      h?.scrollIntoView({ block: "start" });
    }
  }

  for (const b of $$("[data-go]")) {
    b.addEventListener("click", () => show(b.dataset.go as Step));
  }

  window.addEventListener("beforeunload", (e) => {
    if (suppressUnloadWarning) return;
    if (state.step === "review" && !state.sent) {
      e.preventDefault();
    }
  });

  // ---------------------------------------------------------------- story form

  const form = $<HTMLFormElement>("#story-form");
  const themeBoxes = $$<HTMLInputElement>('input[name="themes"]');

  function updateThemeLimit() {
    const chosen = themeBoxes.filter((b) => b.checked).length;
    for (const b of themeBoxes)
      b.disabled = !b.checked && chosen >= config.limits.maxThemes;
    if (chosen >= config.limits.maxThemes) {
      announce(`You've chosen ${chosen} topics, the maximum.`);
    }
  }
  for (const b of themeBoxes) b.addEventListener("change", updateThemeLimit);

  function readForm(): Record<string, unknown> {
    const fd = new FormData(form);
    const str = (k: string) => String(fd.get(k) ?? "").trim();
    const iv: Record<string, unknown> = {
      name: str("name"),
      city: str("city"),
      concerns: str("concerns"),
      experiences: fd.getAll("experiences").map(String),
      themes: fd.getAll("themes").map(String),
      deep: fd.get("deep") === "on",
    };
    for (const k of [
      "customer",
      "home",
      "heating",
      "work",
      "experienceDetails",
    ]) {
      const v = str(k);
      if (v) iv[k] = v;
    }
    return iv;
  }

  function fillForm(iv: Record<string, unknown>) {
    for (const el of [...form.elements] as HTMLInputElement[]) {
      const v = iv[el.name];
      if (v === undefined) continue;
      if (el.type === "radio") el.checked = el.value === v;
      else if (el.type === "checkbox") {
        el.checked = Array.isArray(v) ? v.includes(el.value) : v === true;
      } else el.value = String(v);
    }
    updateThemeLimit();
  }

  function showErrors(errors: Record<string, string>) {
    for (const el of $$("[data-error]"))
      el.textContent = errors[el.dataset.error!] ?? "";
    for (const el of $$<HTMLInputElement>(
      "#story-form input, #story-form textarea",
    )) {
      if (errors[el.name]) el.setAttribute("aria-invalid", "true");
      else el.removeAttribute("aria-invalid");
    }
    const first = Object.keys(errors)[0];
    if (first) {
      const target = form.querySelector<HTMLElement>(`[name="${first}"]`);
      target?.focus();
      announce("Please fix the highlighted answers.");
    }
  }

  function validate(iv: Record<string, unknown>): Record<string, string> {
    const e: Record<string, string> = {};
    if (!iv.name) e.name = "Please enter your name.";
    if (!iv.city) e.city = "Please enter your city or town.";
    const concerns = String(iv.concerns ?? "");
    if (concerns.length < config.interviewLimits.concernsMin) {
      e.concerns = `Please write at least ${config.interviewLimits.concernsMin} characters, in your own words.`;
    }
    const themes = iv.themes as string[];
    if (themes.length < 1 || themes.length > config.limits.maxThemes) {
      e.themes = `Please choose 1 or ${config.limits.maxThemes} topics.`;
    }
    return e;
  }

  // ---------------------------------------------------------------- turnstile

  let widgetId: string | null = null;
  let pendingToken: ((token: string | null) => void) | null = null;

  function turnstileToken(): Promise<string | null> {
    return new Promise((resolve) => {
      const ts = window.turnstile;
      if (!ts) {
        resolve(null);
        return;
      }
      pendingToken = resolve;
      if (widgetId === null) {
        widgetId = ts.render($("#turnstile-box"), {
          sitekey: config.siteKey,
          action: "draft",
          execution: "execute",
          appearance: "interaction-only",
          callback: (token: string) => {
            pendingToken?.(token);
            pendingToken = null;
          },
          "error-callback": () => {
            pendingToken?.(null);
            pendingToken = null;
          },
          "expired-callback": () => {
            if (widgetId) ts.reset(widgetId);
          },
        });
      }
      ts.execute($("#turnstile-box"));
    });
  }
  function resetTurnstile() {
    if (widgetId && window.turnstile) window.turnstile.reset(widgetId);
  }

  // ---------------------------------------------------------------- API

  type Line =
    | ({ type: "result" } & DraftResult)
    | { type: "error"; status: number; code: string; message: string }
    | { type: "working" };

  /** POSTs JSON; reads either a JSON error or an NDJSON stream to its last line. */
  async function callStream(
    url: string,
    body: unknown,
    onWorking: () => void,
  ): Promise<Line & { fields?: Record<string, string> }> {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      return {
        type: "error",
        status: 0,
        code: "network",
        message:
          "We couldn't reach the server. Please check your connection and try again.",
      };
    }
    const type = res.headers.get("Content-Type") ?? "";
    if (!type.includes("ndjson")) {
      try {
        const j = (await res.json()) as {
          error?: {
            code: string;
            message: string;
            fields?: Record<string, string>;
          };
        };
        return {
          type: "error",
          status: res.status,
          code: j.error?.code ?? "error",
          message:
            j.error?.message ?? "Something went wrong. Please try again.",
          fields: j.error?.fields,
        };
      } catch {
        return {
          type: "error",
          status: res.status,
          code: "error",
          message: "Something went wrong. Please try again.",
        };
      }
    }
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let last: Line | null = null;
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        break;
      }
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as Line;
          if (parsed.type === "working") onWorking();
          else last = parsed;
        } catch {
          /* ignore a malformed line */
        }
      }
    }
    return (
      last ?? {
        type: "error",
        status: 0,
        code: "incomplete",
        message:
          "The connection ended before your draft was ready. Please try again.",
      }
    );
  }

  function track(event: BrowserEvent) {
    if (!state.draftId) return;
    try {
      void fetch("/api/comment/event", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftId: state.draftId, event }),
      }).catch(() => undefined);
    } catch {
      /* counting is best-effort */
    }
  }

  // ---------------------------------------------------------------- draft

  const storyError = $("#story-error");
  const draftButton = $<HTMLButtonElement>("#draft-button");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    storyError.textContent = "";
    const iv = readForm();
    const errors = validate(iv);
    showErrors(errors);
    if (Object.keys(errors).length) return;
    state.interview = iv;
    save();

    draftButton.disabled = true;
    draftButton.textContent = "Checking you're not a bot…";
    const token = await turnstileToken();
    draftButton.disabled = false;
    draftButton.textContent = "Write my draft";
    if (!token) {
      storyError.textContent =
        "We couldn't confirm you're not a bot. Please try again.";
      resetTurnstile();
      return;
    }

    show("drafting");
    const started = Date.now();
    const progress = $("#drafting-progress");
    progress.textContent = "This usually takes 10 to 30 seconds.";
    const line = await callStream(
      "/api/comment/draft",
      { interview: iv, turnstileToken: token },
      () => {
        const secs = Math.round((Date.now() - started) / 1000);
        progress.textContent = `Still writing… (${secs} seconds). Longer letters take longer.`;
      },
    );
    resetTurnstile();

    if (line.type !== "result") {
      const err = line as { message: string; fields?: Record<string, string> };
      show("story");
      if (err.fields) showErrors(err.fields);
      storyError.textContent = err.message;
      return;
    }
    state = {
      ...state,
      draftId: line.draftId,
      originalText: line.letterText,
      currentText: line.letterText,
      flags: line.flags,
      claimsUsed: line.claimsUsed,
      words: line.words,
      maxWords: line.maxWords,
      overLimit: line.overLimit,
      preview: line.preview,
      revisionUsed: false,
      includeDisclosure: true,
      confirmed: false,
      sent: false,
    };
    show("review");
    announce("Your draft is ready.");
  });

  // ---------------------------------------------------------------- review

  const letter = $<HTMLTextAreaElement>("#letter");
  const disclosure = $<HTMLInputElement>("#disclosure");
  const confirmBox = $<HTMLInputElement>("#confirm");
  const sendButtons = $$<HTMLButtonElement>("[data-send]");
  const reviseInput = $<HTMLInputElement>("#revise-instruction");
  const reviseButton = $<HTMLButtonElement>("#revise-button");
  const reviseStatus = $("#revise-status");
  const sendStatus = $("#send-status");

  function updateWordCount() {
    const body = extractBody(letter.value, config.disclosureLine);
    const n = wordCount(body);
    $("#word-count").textContent =
      state.maxWords > 0
        ? `About ${n} words in the body of the letter (aim for ${state.maxWords} or fewer).`
        : `About ${n} words.`;
  }

  function renderReview() {
    letter.value = state.currentText;
    disclosure.checked = state.includeDisclosure;
    confirmBox.checked = state.confirmed;
    $("#preview-note").hidden = !state.preview;

    const flagsBox = $("#flags");
    const list = $("#flag-list");
    list.replaceChildren(
      ...state.flags.map((f) => {
        const v = flagView(f);
        const li = document.createElement("li");
        const strong = document.createElement("strong");
        strong.textContent = v.label;
        li.append(strong, document.createTextNode(` — ${v.note}`));
        if (v.context) {
          const q = document.createElement("span");
          q.className = "block text-ink/80";
          q.textContent = `“${v.context}”`;
          li.append(q);
        }
        return li;
      }),
    );
    flagsBox.hidden = state.flags.length === 0;

    const over = $("#over-limit");
    over.hidden = !state.overLimit;
    over.textContent = state.overLimit
      ? `This draft is longer than the ${state.maxWords}-word target. Consider trimming it, or ask for a shorter revision.`
      : "";

    const facts = $("#facts-used");
    facts.replaceChildren(
      ...state.claimsUsed.map((c) => {
        const li = document.createElement("li");
        const p = document.createElement("p");
        p.textContent = c.claim;
        const src = document.createElement("p");
        src.className = "text-sm";
        src.append(document.createTextNode("Source: "));
        if (c.source_url) {
          const a = document.createElement("a");
          a.href = c.source_url;
          a.textContent = c.source;
          a.className = "underline";
          a.target = "_blank";
          a.rel = "noopener";
          src.append(a);
        } else {
          src.append(document.createTextNode(c.source));
        }
        li.append(p, src);
        return li;
      }),
    );

    reviseInput.disabled = state.revisionUsed;
    reviseButton.disabled = state.revisionUsed;
    if (state.revisionUsed)
      reviseStatus.textContent =
        "You've used this draft's revision. You can keep editing it yourself.";
    updateSendEnabled();
    updateWordCount();
  }

  letter.addEventListener("input", () => {
    state.currentText = letter.value;
    save();
    updateWordCount();
  });

  disclosure.addEventListener("change", () => {
    state.includeDisclosure = disclosure.checked;
    letter.value = toggleDisclosure(
      letter.value,
      config.disclosureLine,
      disclosure.checked,
    );
    state.currentText = letter.value;
    save();
    updateWordCount();
  });

  function updateSendEnabled() {
    for (const b of sendButtons) b.disabled = !state.confirmed;
  }
  confirmBox.addEventListener("change", () => {
    state.confirmed = confirmBox.checked;
    save();
    updateSendEnabled();
  });

  // ---------------------------------------------------------------- revise

  reviseButton.addEventListener("click", async () => {
    const instruction = reviseInput.value.trim();
    if (!instruction) {
      reviseStatus.textContent = "Please describe the change you'd like.";
      reviseInput.focus();
      return;
    }
    if (!state.draftId || !state.interview) return;
    reviseButton.disabled = true;
    reviseInput.disabled = true;
    letter.readOnly = true;
    disclosure.disabled = true;
    reviseStatus.textContent = "Revising… this usually takes 10 to 30 seconds.";
    const line = await callStream(
      "/api/comment/revise",
      {
        draftId: state.draftId,
        originalText: state.originalText,
        currentText: letter.value,
        instruction,
        interview: state.interview,
        includeDisclosure: state.includeDisclosure,
      },
      () => (reviseStatus.textContent = "Still revising…"),
    );
    letter.readOnly = false;
    disclosure.disabled = false;
    if (line.type === "result") {
      state = {
        ...state,
        currentText: line.letterText,
        originalText: line.letterText,
        // The checkbox follows the letter we got back, whatever was sent.
        includeDisclosure: line.letterText.includes(config.disclosureLine),
        flags: line.flags,
        claimsUsed: line.claimsUsed,
        words: line.words,
        overLimit: line.overLimit,
        revisionUsed: true,
        confirmed: false,
      };
      save();
      renderReview();
      reviseStatus.textContent =
        "Revised. Please read it again before sending.";
      announce(
        "Your revised letter is ready. Please read it again before sending.",
      );
      letter.focus();
      return;
    }
    const err = line as { code: string; message: string };
    // Failures after the request reached the model spend the revision; the
    // server refuses everything else before spending it.
    state.revisionUsed = [
      "generation",
      "busy",
      "incomplete",
      "revision_used",
      "revision_failed",
    ].includes(err.code);
    save();
    renderReview();
    reviseStatus.textContent = err.message;
    announce(err.message);
  });

  // ---------------------------------------------------------------- send

  function emailParts() {
    const cc = [...config.cc];
    const ccWcec = root.querySelector<HTMLInputElement>("#cc-wcec");
    if (ccWcec?.checked && config.wcecCcAddress) cc.push(config.wcecCcAddress);
    return { to: config.to, cc, subject: config.subject, body: letter.value };
  }

  async function copyLetter(): Promise<boolean> {
    if (!navigator.clipboard?.writeText) return false;
    try {
      await navigator.clipboard.writeText(letter.value);
      return true;
    } catch {
      return false;
    }
  }

  function linkElement(href: string, label: string, newTab: boolean) {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = label;
    a.className = "font-semibold underline";
    if (newTab) {
      a.target = "_blank";
      a.rel = "noopener";
    }
    return a;
  }

  function showSendStatus(message: string, link?: HTMLAnchorElement) {
    const p = document.createElement("p");
    p.textContent = message;
    sendStatus.replaceChildren(p);
    if (link) {
      const p2 = document.createElement("p");
      p2.className = "mt-1";
      p2.append(link);
      sendStatus.append(p2);
    }
  }

  function manualCopy(link?: HTMLAnchorElement) {
    letter.focus();
    letter.select();
    track("copy_failed");
    showSendStatus(
      "Your browser didn't let us copy automatically. Press Ctrl+C (or ⌘C, or long-press → Copy) to copy the selected letter, then open your email.",
      link,
    );
  }

  function openMailto(url: string) {
    suppressUnloadWarning = true;
    window.location.href = url;
    window.setTimeout(() => (suppressUnloadWarning = false), 1000);
  }

  async function sendViaWeb(link: EmailLink, label: string) {
    if (link.withBody) {
      window.open(link.url, "_blank", "noopener");
      showSendStatus(
        `Opened ${label} with your letter. Check it, then press Send.`,
        linkElement(link.url, `Open ${label} →`, true),
      );
      return;
    }
    // Copy first: opening a window first takes focus and makes the copy fail.
    const fallback = linkElement(link.noBodyUrl, `Open ${label} →`, true);
    if (await copyLetter()) {
      showSendStatus("Letter copied ✓ — paste it into the message.", fallback);
      window.open(link.noBodyUrl, "_blank", "noopener");
    } else {
      manualCopy(fallback);
    }
  }

  for (const b of sendButtons) {
    b.addEventListener("click", async () => {
      if (!state.confirmed) return;
      state.currentText = letter.value;
      save();
      const links = emailLinks(emailParts(), config.limits);
      const kind = b.dataset.send;
      $("#copy-help").hidden = kind !== "copy";
      if (kind === "email_app") {
        track("send_email_app");
        if (links.mailto.withBody) {
          showSendStatus(
            "Opening your email app with your letter. Check it, then press Send.",
            linkElement(links.mailto.url, "Open email app →", false),
          );
          openMailto(links.mailto.url);
          return;
        }
        const fallback = linkElement(
          links.mailto.noBodyUrl,
          "Open email app →",
          false,
        );
        if (await copyLetter()) {
          showSendStatus(
            "Letter copied ✓ — paste it into the message.",
            fallback,
          );
          openMailto(links.mailto.noBodyUrl);
        } else {
          manualCopy(fallback);
        }
      } else if (kind === "gmail") {
        track("send_gmail");
        await sendViaWeb(links.gmail, "Gmail");
      } else if (kind === "outlook") {
        track("send_outlook");
        await sendViaWeb(links.outlook, "Outlook.com");
      } else if (kind === "copy") {
        track("send_copy");
        if (await copyLetter()) {
          showSendStatus(
            "Letter copied ✓ — paste it into an email to the addresses above, with the subject shown.",
          );
        } else {
          manualCopy();
        }
      }
    });
  }

  // ---------------------------------------------------------------- finish / restart

  $("#finish-button").addEventListener("click", () => {
    track("finished");
    clear();
    state = { ...blankState(), sent: true };
    form.reset();
    show("thanks");
  });

  function restart() {
    if (
      state.step === "review" &&
      !window.confirm("Start over? Your current letter will be lost.")
    )
      return;
    clear();
    state = blankState();
    form.reset();
    updateThemeLimit();
    sendStatus.replaceChildren();
    reviseInput.value = "";
    reviseStatus.textContent = "";
    show("story");
  }
  $("#restart-button").addEventListener("click", restart);
  $("#restart-button-2").addEventListener("click", restart);

  $("#share-button").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}`;
    const shareStatus = $("#share-status");
    const nav = navigator as Navigator & {
      share?: (d: ShareData) => Promise<void>;
    };
    if (nav.share) {
      try {
        await nav.share({ title: "Comment on PSE's 2027 energy plan", url });
        return;
      } catch {
        /* cancelled: fall back to copy */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      shareStatus.textContent = "Link copied ✓";
    } catch {
      shareStatus.textContent = `Share this link: ${url}`;
    }
  });

  // ---------------------------------------------------------------- start

  if (state.interview) fillForm(state.interview);
  show(state.step, false);
}

// Last, so every module-level const (STORAGE_KEY etc.) is initialised first.
const root = document.getElementById("comment-tool");
if (root) init(root);

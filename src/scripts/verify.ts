// Browser side of /verify: only the example-paragraph button. Everything
// it shows is inserted as text (textContent), never as HTML.

import { flagView } from "../lib/comment/flag-messages";
import type { Flag } from "../lib/comment/types";

const button = document.getElementById(
  "sample-button",
) as HTMLButtonElement | null;
const status = document.getElementById("sample-status");
const box = document.getElementById("sample");

function say(text: string): void {
  if (status) status.textContent = text;
}

async function generate(): Promise<void> {
  if (!button || !box) return;
  const claimId = button.dataset.claimId ?? "";
  const fingerprint = button.dataset.fingerprint ?? "";
  button.disabled = true;
  say("Writing… this takes 10 to 30 seconds.");
  try {
    const res = await fetch("/api/verify/sample", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claimId, fingerprint }),
    });
    const data = (await res.json().catch(() => null)) as {
      body?: string;
      flags?: Flag[];
      cached?: boolean;
      error?: { message?: string; kinds?: string[] };
    } | null;
    if (!res.ok || !data || typeof data.body !== "string") {
      const msg =
        data?.error?.message ??
        "The example could not be written. Please try again.";
      const kinds = data?.error?.kinds;
      say(kinds?.length ? `${msg} (checks tripped: ${kinds.join(", ")})` : msg);
      button.disabled = res.status === 409;
      if (res.status === 409) {
        const a = document.createElement("a");
        a.href = location.pathname + location.search;
        a.textContent = " Reload.";
        a.className = "underline";
        status?.append(a);
      }
      return;
    }
    const para = document.createElement("div");
    para.className =
      "whitespace-pre-wrap rounded bg-surface p-4 leading-relaxed";
    para.textContent = data.body;
    button.replaceWith(para);
    if (data.flags?.length) {
      const ul = document.createElement("ul");
      ul.className = "mt-3 space-y-2 text-sm";
      for (const f of data.flags) {
        const v = flagView(f);
        const li = document.createElement("li");
        const b = document.createElement("strong");
        b.textContent = v.label;
        li.append(b, ` — ${v.note}`);
        ul.append(li);
      }
      para.after(ul);
    }
    say(data.cached ? "" : "Written just now.");
  } catch {
    say("The example could not be written. Please try again.");
    button.disabled = false;
  }
}

button?.addEventListener("click", () => void generate());

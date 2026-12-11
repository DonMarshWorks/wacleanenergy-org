# Comment assistant — email client test matrix

Manual test before launch. Long `mailto:` links are cut off by some
email apps, so the page puts the letter in the link only when it is
short enough (1,900 characters for the email app, 2,000 for Gmail and
Outlook.com). Otherwise it copies the letter and opens an empty
message. This matrix confirms those limits on real clients.

## How to test

On the **preview** site, write one standard letter (~400 words) and one
deep letter (~800 words). For each client below, tick the confirmation
box and try the matching button. Record:

- **Opens?** Did a compose window open with To, CC and Subject filled?
- **Body?** Was the body filled in, empty (copied instead), or cut off?
- **Paste?** If copied, did pasting give the whole letter with line breaks?
- **Back?** On phones: after switching back to the browser, is the
  letter still on the page?

Also test once with clipboard permission denied (the page should
select the text and tell you to copy it yourself), and once with a
pop-up blocker on (the "Open Gmail →" link should still work).

| Client | Button | 400 words | 800 words | Notes |
|---|---|---|---|---|
| Outlook classic (Windows) | Copy & open email app | | | |
| New Outlook (Windows) | Copy & open email app | | | |
| Apple Mail (macOS) | Copy & open email app | | | |
| Apple Mail (iOS) | Copy & open email app | | | |
| Gmail app (Android) | Copy & open email app | | | |
| Gmail web (desktop) | Open in Gmail | | | |
| Outlook.com web (desktop) | Open in Outlook.com | | | |
| Gmail / Outlook.com (phone browser) | Open in … | | | |
| Any | Copy text | | | |

If every client handles bodies past 2,000 characters, `webComposeMaxChars`
in `settings.ts` may be raised. Keep `mailtoMaxChars` at 1,900 unless
Outlook classic passes at the higher value.

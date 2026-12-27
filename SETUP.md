# Setup & workflow (work from any computer)

Everything that matters lives in the cloud, not on any single laptop:

| Thing | Where it lives | Affected by switching computers? |
| --- | --- | --- |
| Source code | GitHub — `lindalin-CF/ai-time-machine` | No — just `git clone` it |
| Live website | Your Cloudflare account (`*.workers.dev`) | No — `npm run deploy` updates it |
| Database (D1) & screenshots (R2) | Cloudflare | No — always in the cloud |
| Upload secret (`UPLOAD_TOKEN`) | Cloudflare secret | No — already set, don't redo |
| Login sessions (`.capture-profile/`) | **Only the laptop you captured from** | **Yes** — re-login once on a new machine |

Live site: <https://ai-portal-library.monthtest970509.workers.dev>

---

## One-time setup on a new computer (macOS)

### 1. Install the tools

```bash
# Homebrew (skip if you already have it)
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

# Node.js, Git, and the GitHub CLI
brew install node git gh
```

### 2. Get the code

```bash
cd ~/Desktop                       # or wherever you keep projects
git clone https://github.com/lindalin-CF/ai-time-machine.git
cd ai-time-machine
npm install
```

### 3. Log in to the two accounts (these are different things)

```bash
# GitHub — lets you PUSH code
gh auth login          # choose: GitHub.com -> HTTPS -> log in with a browser

# Cloudflare — lets you DEPLOY the website
npx wrangler login     # opens a browser; log into the account that owns ai-portal-library
```

Confirm you're on the right Cloudflare account (important if you have more than one):

```bash
npx wrangler whoami
```

> `wrangler deploy` deploys to whichever Cloudflare account you're logged into
> (there is no `account_id` pinned in `wrangler.jsonc`).

---

## Daily workflow (every time you make a change)

```bash
git pull origin main       # 1. ALWAYS pull first (see the two-computer rule below)
# ...make your edits...
git add -A
git commit -m "describe what you changed"
git push origin main       # 2. push code to GitHub
npm run deploy             # 3. deploy the site to Cloudflare
```

Then hard-refresh the site to clear the browser cache: **Cmd + Shift + R**.

### Do I need `npm install`?

Only when a change adds a **new package** — i.e. when `git pull` changes
`package.json`. Pure front-end / bug-fix / style changes don't need it. When in
doubt, running `npm install` again is harmless (it just confirms everything's there).

---

## ⚠️ The one rule when using two computers

**Always `git pull origin main` before you start editing.**

If you push from laptop A, then edit on laptop B without pulling first, the two
diverge and your next push is rejected with a conflict. Habit to keep:
**pull before you start, push when you finish.**

If a push is ever rejected as out of date:

```bash
git pull --rebase origin main    # replay your commits on top of the latest
# resolve conflicts if any, then:
git push origin main
```

---

## Re-capturing screenshots on a new computer

The screenshots come from a script that runs on **your** machine (your home IP +
your real logins), because the AI portals block datacenter IPs. See
`scripts/local-capture/`.

Because the login sessions in `.capture-profile/` are **not** in Git, the first
run on a new computer needs a fresh login to each portal:

```bash
cd scripts/local-capture
npm install                                  # first time only
UPLOAD_TOKEN=<the same token you set in Cloudflare> node capture.mjs
```

- A Chrome window opens. When it stops on each portal, log in, then press **Enter**
  to capture. Logins are saved to `.capture-profile/` and reused next time.
- The script will **not** upload a logged-out page — if it still looks logged out
  it asks you to log in and retry (or `s` to skip).
- `UPLOAD_TOKEN` must match the Cloudflare secret. You set it once with
  `npx wrangler secret put UPLOAD_TOKEN`; it stays in the cloud, so you only need
  to pass the same value on the command line when running the script.

Uploads are **on hold**: the site doesn't show them (or make their week the
latest one) until they are redacted and released. See "Weekly order" below.

Other options:

```bash
node capture.mjs claude chatgpt    # only specific portals (by slug)
node capture.mjs --auto            # no pausing (use once you're already logged in)
node capture.mjs --auto --wait=10  # wait 10s per page before capturing (default 6)
node capture.mjs --week=2026-08-10 # store under a specific week
```

---

## Before you capture

Every screenshot should show the product, not the state of the account or the
capture browser. Before each run (`capture.mjs` prints this list, and a note
before Muse and Qwen):

- **Cookie banners:** dismiss every cookie or consent banner once in the
  capture profile (`.capture-profile/`), so later runs don't show it. A banner
  can also hide the account area.
- **Start screen:** each portal is on its start screen, with no open
  conversation, room, popup or loading state.
- **Muse:** on its start screen with the chat list open, never inside a room or
  sub-chat room (a room shows a conversation). muse.ai reopens the last room,
  and no URL is known that always opens the start screen, so go back by hand
  and capture Muse interactively, not with `--auto`.

If a capture breaks this list, recapture it before `/redact-week`. A recapture
replaces the R2 object at once, so `/redact-week` archives the new one; check
that the image it replaced is in `~/AI-Surface-Archive/` too.

## Weekly order

Every week, in this order (run the slash commands in Claude Code, with
`UPLOAD_TOKEN` exported):

1. **Capture**: `node capture.mjs --auto` in `scripts/local-capture/`. Every
   upload is stored **on hold** (`captures.held = 1`): no page, API response,
   feed or `/img/<key>` URL shows it, and the site keeps showing the previous
   week as the latest one.
2. **`/redact-week <week>`**: redacts account details and builds a local review page.
3. **upload all**: reply "upload all" (or "upload all except …") to upload the
   redacted images. They are still on hold afterwards.
4. **`/release-week <week>`**: checks every held capture against the redaction
   ledger, releases the redacted ones (`POST /api/weeks/<week>/release`), and
   checks the API and homepage show the week. It refuses unredacted captures
   unless you say "release anyway <slug>".
5. **`/analyze-week <week>`**: writes the design analyses for review.
6. **publish all**: reply "publish all" to publish them.

Requests with `Authorization: Bearer $UPLOAD_TOKEN` see held captures
(`/api/captures?week=…`, `/api/weeks`, `/img/…`); the scripts send it
themselves and never print it. Cloud captures started by hand through the token-gated
`/api/capture/*` endpoints (logged out, no cookies) are held too, until `/release-week`.
No cron starts a capture.

---

## Database migrations

Run a new migration on the remote database **before** deploying the code that
uses it (the Worker tolerates a missing column, but the feature only works
after the migration). For the on-hold step (migration 0011):

```bash
npm run db:migrate:held:remote     # then: npm run deploy
```

---

## No automatic capture

No cron starts a capture: every week is captured locally with
`node capture.mjs` and goes through the weekly order above. The only cron in
`wrangler.jsonc` is `30 3 * * *`, which deletes voice-guide questions older than
360 days.

A cloud capture (logged out, desktop only, held until `/release-week`) still runs only when
you call `POST /api/capture/run` or `POST /api/capture/portal` yourself with the
upload token.

---

## Handy commands

```bash
npm run dev            # run the site locally at http://localhost:8787
npm run deploy         # deploy to Cloudflare
npx wrangler whoami    # check which Cloudflare account you're on
git status             # see what you've changed
git log --oneline -5   # recent commits
```

# Developing Budget Calendar

For people working on the code. Using the app? See the [README](../README.md). AI agents start at [AGENTS.md](../AGENTS.md).

## Setup from source

Requires Node 20+. Nothing else to install: the database is built in.

```bash
bash init.sh        # API server (with its database) → web app, waits for health
# → http://localhost:5173
```

The first run creates `.env` from `.env.example` and keeps your data in `data/` (see *Where the data lives* below). That's the development setup: the API on `:5180` and Vite on `:5173`, with live reloading. Tests: `npm test` (no Docker or network needed).

**One program, one address.** `npm run build` builds the web app (`dist/`) and bundles the server (`dist-server/`); `npm start` then runs both from one server at **http://localhost:5180** — the page, its API and the scheduled jobs. If 5180 is taken it uses the next free port and says which (set `API_PORT` in `.env` to choose; links in emails follow the address it runs on, or `APP_URL`). Stop it with Ctrl+C: it finishes AI work already paid for, then closes the database.

**Where an installed copy keeps your things.** Run anywhere but a set-up checkout, `npm start` keeps everything of yours — settings and keys (`.env`), the database, logs and backups — in one folder: `~/Library/Application Support/Budget Calendar` on a Mac, `%APPDATA%\Budget Calendar` on Windows (`~/.local/share/budget-calendar` on Linux). It's made on first start, with a private `.env`. In a checkout with its own `.env` (yours, after `bash init.sh`), `npm start` uses that instead, so both ways of running see the same data. `BUDGET_HOME=/some/folder` picks any other folder.

**On Windows:** everything works except reading receipts from a folder, which uses macOS's own picture tools; the Receipts page says so. `npm start` and the desktop app don't need bash or Docker.

## The desktop app

`desktop/main.ts` (Electron) starts the same server as `npm start` on the per-user folder and opens a window on it; see the README for what it does.

- **Try it from a checkout:** `npm run desktop` builds everything and opens it. A copy run like this (or on any `BUDGET_HOME` folder) never registers itself to open at login and never looks for updates.
- **Installers:** `npm run desktop:dist` makes a Mac `.dmg` and `.zip` (or, on Windows, an installer) in `release/`, using `electron-builder.config.mjs`. Without a signing certificate the Mac app is signed ad hoc (`identity: '-'`, no hardened runtime): macOS can't say who made it, so the first open is allowed in System Settings › Privacy & Security › **Open Anyway**. Left fully unsigned, a downloaded copy says it's "damaged" with no way past it but Terminal, so every Mac build checks its signature (`codesign --verify --deep --strict`, the `afterSign` hook `verifyMacSignature`) before packing or uploading, and stops if it doesn't hold. Windows shows a SmartScreen warning (**More info → Run anyway**); it stays unsigned by choice.
- Started from a terminal that sets `ELECTRON_RUN_AS_NODE` (VS Code's does), Electron runs as plain Node and fails on its own imports; clear it first: `env -u ELECTRON_RUN_AS_NODE npm run desktop`.
- Electron is pinned (`electron@44.13.3`); it no longer downloads itself on install, so after `npm ci` run `node node_modules/electron/install.js` before `npm run desktop` (electron-builder fetches its own copy for installers).

## Releases

Every push and pull request runs **CI** (`.github/workflows/ci.yml`) on a Mac and on Windows: the type check, the whole test suite, and then the installers are built and thrown away — with the signing settings present but empty, exactly as a release without a certificate has them — so a release is never the first to find out that an installer doesn't build. (An empty `CSC_LINK` used to stop the Mac build; `dropEmptySigning` in `electron-builder.config.mjs` now treats empty signing settings as not given. A pull request with no certificate still ad-hoc signs, because electron-builder otherwise skips signing on pull requests and the Mac signature check then fails.) Tests get 30 seconds each, because GitHub's machines are several times slower than a desk computer.

Releases are made from the public copy of this repository (`scripts/export-public.sh`), under the owner's personal GitHub account — never a work account.

1. Set `"version"` in `package.json` (say `1.1.0`), commit, and export: `bash scripts/export-public.sh`, then commit and push the snapshot to the personal GitHub repository.
2. Push a tag there: `git tag v1.1.0 && git push origin v1.1.0`. The **Release** workflow (`.github/workflows/release.yml`) first checks the tag is `v` + package.json's version (electron-builder publishes to that, whatever the tag) and makes one draft release; then it runs the tests on a Mac and on Windows, builds the installers (Mac for Apple Silicon and Intel, and Windows), and uploads them to that **draft**. Checkouts don't keep the job's token, so package install scripts can't use it.
3. Read the draft, then **Publish** it. Installed copies look for published releases every few hours, download the new version in the background, and install it when they quit (or at once, from **Restart to update** in the menu-bar/tray menu). The new version backs up the database before it changes anything.

**CI** (`.github/workflows/ci.yml`) runs the type check and the whole suite on a Mac and on Windows on every push.

**Security scan** (`.github/workflows/security-scan.yml`) runs on every pull request, every push to `main`, and when started by hand. It uses free, pinned tools only: Gitleaks for secrets in the commits the pull request or push added (merge commits included), OSV-Scanner for every committed lockfile, and the open-source Semgrep CLI for the TypeScript, React, server, and desktop code. Scanner jobs can only read the repository; a separate report job publishes tables and the check runs **Gitleaks Findings**, **OSV-Scanner Findings**, and **Semgrep Findings**. Gitleaks reads `.gitleaks.toml` and `.gitleaksignore` from the base revision, and published secret findings keep only the rule, file, line, and commit. Dependency ignores go in `osv-scanner.toml` and must name a reason and an expiry date. No paid GitHub Advanced Security, Gitleaks action, or Semgrep app token is used.

**Mac signing and notarizing** need the Apple Developer Program ($99 a year). With it, add these repository secrets and the Release workflow signs, notarizes and turns on Mac updates by itself: `MAC_CERTIFICATE_P12_BASE64` (the Developer ID Application certificate, exported as .p12, base64), `MAC_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. Without them the Mac app is signed ad hoc only and doesn't update itself (updates need a Developer ID signature); people download each new version instead. Windows is unsigned by choice and updates itself.

## Configuring by hand

Settings writes everything a person needs; these are for developers and unusual setups. Every key lives in `.env` beside the data (in a checkout, the repository's own `.env`, gitignored); `AGENTS.md › Environment` lists them all.

- **Bank:** `SIMPLEFIN_SETUP_TOKEN=…` put in by hand is traded for a connection on the first fetch (`SIMPLEFIN_ACCESS_URL` — treat it like a password). `SIMPLEFIN_AUTO_SYNC_HOURS` sets the default sync interval (Settings › Bank wins).
- **AI:** keys are read from `.env` only — a key exported in your shell is never used — and only the AWS region falls back to the shell's `AWS_REGION` when `.env` has none. `BEDROCK_MODEL_ID`, `ANTHROPIC_MODEL` and `OPENAI_MODEL` set each service's default model. The built-in prompts live in `server/ai/prompts.ts`.
- **Email:** `GMAIL_ADDRESS=` and `GMAIL_APP_PASSWORD=` can be added by hand (then click **Check again** in Settings).
- **Ports and addresses:** `API_PORT` (5180), `PORT=5174 bash init.sh` for Vite, `APP_URL` for links in emails.
- **Receipts:** `RECEIPTS_DIR` is the folder pictures arrive in (default iCloud Drive/Receipts). HEIC pictures are decoded in the page by libheif (LGPL-3.0, the `libheif-js` package), loaded only when needed.

## Email: send-only access with Google sign-in (optional, about 5 minutes)

An app password can do more than send; Gmail would also accept it for reading mail. If you'd rather the app could *only* send, use Google sign-in instead. The app then keeps a token for Gmail's `gmail.send` permission, which cannot read your inbox. When both are set up, this one is used.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Gmail API** (APIs & Services → Library).
2. Set up the **OAuth consent screen** as **External** and **publish it** (Audience → **Publish app**). Left in "Testing", Google expires the sign-in every 7 days.
3. Create a client of type **Desktop app** and put its ID and secret in `.env` as `GOOGLE_CLIENT_ID=…` and `GOOGLE_CLIENT_SECRET=…`.
4. In **Settings**, click **Connect Gmail** and allow **Send email on your behalf**. When Google says the app is unverified, choose **Advanced → Go to Budget Calendar**; it's your own app.

## Where the data lives (technical)

All data is stored in **Postgres**, behind a small local API server; the browser app keeps nothing itself. `bash init.sh` starts the API (`:5180`, which opens the database and applies schema migrations) and the web app (`:5173`). The ports are yours to change: `API_PORT` in `.env`, and `PORT=5174 bash init.sh` for the web app.

- **Built in, by default.** The database is PGlite — real Postgres compiled to WebAssembly, running inside the API server — with its files in a folder: `data/` beside `.env` (gitignored), or wherever `BUDGET_DATA_DIR` says. Nothing to install or start. Only one copy of the app can use the folder at a time; a second one is refused with a message saying so.
- **Backups.** **Settings → Your data → Back up now** downloads everything — accounts, history, settings, receipts, chats — as one file; keys and passwords (the `.env`) are never in it. **Restore from a backup…** puts one back, after asking: what's there now is saved as a backup first, a backup from an older version is brought up to date, and one from a newer version is refused. The app also backs up on its own, every day (keeping the last 7) and before an update changes the database, into `backups/` beside `.env`. With a Postgres server instead (below), use that server's own `pg_dump`.
- **Or a Postgres server.** Set `BUDGET_DB_PASSWORD` in `.env` and `init.sh` starts the Postgres in `docker-compose.yml` (a `postgres:16-alpine` container on `127.0.0.1:${BUDGET_DB_PORT:-5439}`), or set `DATABASE_URL` to use any server. `npm run db:up`, `db:down` and `db:psql` are for the Docker one.
- Everything listens on `127.0.0.1` only — not reachable from your network.
- **The log.** The server writes what it prints to `logs/budget-calendar.log` beside `.env` (gitignored), starting a new file at 1 MB and keeping the last three; Settings › About's **Copy diagnostics** reads the latest problems from it, scrubbed (`server/log.ts`).
- Tables: `accounts`, `transactions` (bank extras like payee/MCC in `bank_meta`), `import_batches`, `recurring_rules`, `recurring_exceptions`, `settings`, `simplefin_sync_runs`, `ai_description_categories` (what the AI learned about each kind of transaction), `ai_reports`, `ai_weekly_assessments`, `chat_conversations`, `chat_messages`, `receipts`, `alert_runs`, `alert_log`, `budget_emails`.
- **Moving from Docker to the built-in database** (once): `npm run move-data` copies everything from the Docker Postgres into `data/` (or `npm run move-data -- --to <folder>`), then checks every table — row counts, the cents per account, and every row's contents — and keeps nothing if anything differs. The Docker data is only read, never changed. Moving doesn't switch the app over; the command prints the two steps that do (put a `#` in front of `BUDGET_DB_PASSWORD` in `.env`, then `bash init.sh`), and removing the `#` goes back.
- With Docker, data lives in the `budget-calendar-postgres-data` volume. `docker compose down -v` **deletes it**; `npm run db:down` just stops the container. Back up with `docker exec budget-calendar-postgres pg_dump -U budget_calendar budget_calendar > backup.sql`.
- **Coming from the old browser-storage version?** Open the app in the same browser you used before: a banner offers to move your accounts, transactions, and recurring rules into Postgres. The browser copy is left untouched as a backup.

## Layer architecture

```
components → hooks → services → db        (src/types shared by all)
```

| Layer | Role | Hard rules (enforced by tests) |
| --- | --- | --- |
| `src/components/` | Presentation | never touches db/Dexie or business services (pure formatters `money`/`dateUtils` allowlisted) |
| `src/hooks/` | State & orchestration | reaches persistence only through `services/dataService.ts` |
| `src/services/` | Business logic: recurrence, balance, amount/date handling | framework-free, no React |
| `src/db/` | Repositories that call the local API (`src/db/http.ts` holds the only `fetch()` in `src/`) | imports nothing above it; Dexie only in `legacyIndexedDb.ts`, for the one-time move of old browser data |
| `server/` | The API server, Postgres, bank sync, AI, email | may reuse only the pure parts of `src/services`; nothing in `src/` ever imports it |

The rules are executable: `npm run test:arch` scans real import statements and fails with *what / why / how-to-fix* messages. `bash quality-sweep.sh` additionally hunts dead exports, debug artifacts, stale docs, personal data (the gitignored `.private-terms` list) and an invalid `feature_list.json`.

This repo is harness-engineered for AI agents — see **[AGENTS.md](AGENTS.md)** for the agent entry point and `feature_list.json` for the feature registry with per-feature verification steps.

All money is integer cents internally; dollars appear only at the display edge.

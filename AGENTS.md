# AGENTS.md — Budget Calendar

Single-user personal cash-flow calendar: a React SPA, a local API server and **Postgres, the single source of truth** (decision 2026-09-20: server-only — no browser-side persistence, no offline cache). By default Postgres is built in — PGlite (Postgres in WebAssembly) in a data folder — so nothing needs Docker; a Postgres server (the optional Docker one, or any `DATABASE_URL`) runs the same SQL and migrations (decision 2026-10-17: the app must install on Mac and Windows for non-technical people). Optional SimpleFIN bank sync runs server-side. Everything binds to loopback; there is no auth because nothing is exposed.

This file is the entry point for AI agents; start here. The file-by-file detail and the full mechanism behind each invariant are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Quick start

```bash
bash init.sh          # zero → API :5180 (built-in database in data/) + web http://localhost:5173 (idempotent; Docker only if .env sets BUDGET_DB_PASSWORD)
bash agent-status.sh  # orient: web / API / Postgres row counts / git / features / build
```

Work queue: read `feature_list.json`, pick the lowest-priority-number item with `"passes": false`, implement, verify against its `verification` steps, flip the flag. Log your session in `claude-progress.txt` before stopping.

## Architecture

```
browser (src/)                                   Node (server/)
  components/  presentation only                   main.ts       entrypoint: migrate → serve → jobs
  hooks/       state & orchestration               app.ts        Hono HTTP API (guards, RPC, SimpleFIN routes)
  services/    pure business logic + facade        validation.ts zod schema per RPC method
  db/          repository layer = HTTP client ───▶ repos.ts      Postgres repositories (implements RepoApi)
  types/       shared types + RepoApi contract     simplefin*.ts, bankSync.ts, jobs.ts   bank sync + scheduler
                                                   db/, migrations/   pg client, forward-only SQL migrations
```

Browser dependency rule: components → hooks → services → db (never reversed, never skipped). `src/db/*Repo.ts` keep repository semantics but call the API via `src/db/http.ts` (`rpc('<method>', …args)` → `POST /api/rpc/<method>`). The **`RepoApi` interface in `src/types`** is the contract both sides implement — add a method there first, then `server/validation.ts` (it won't typecheck without a schema), `server/repos.ts`, and a `src/db/` wrapper.

Layer rules (mechanically enforced by `tests/architecture/layers.test.ts` — run `npm run test:arch`):

| Layer | May import | Must never import |
| --- | --- | --- |
| `components/` | components, hooks, types, **allowlisted pure formatters** (`services/money`, `services/dateUtils`) | db, dexie, any other service |
| `hooks/` | services, types | db, dexie, components |
| `services/` | services, db, types | react, components, hooks |
| `db/` | types (+ dexie in `legacyIndexedDb.ts` only) | services, hooks, components |
| `server/` | server, `src/types`, and any `src/services` module whose whole import closure is pure (no db, hooks, components, React) — e.g. the alert digest reuses the forecast | `src/db`, `src/hooks`, `src/components`, or a service that reaches them |
| anything in `src/` | — | `server/` (never bundle server code) |

Boundaries: exactly one `fetch()` in `src/` — in `src/db/http.ts`, same-origin `/api/…` only (Vite proxies `/api` → API server). `dexie` only in `src/db/legacyIndexedDb.ts` (one-time read of pre-Postgres browser data). `electron` only in `desktop/main.ts`.

Conventions that recur across features:

- State that must survive Settings' whole-object saves lives in its own `settings` row (`ai-prompts`, `desktop`, `cal-day`, `cal-celebrated`), never in `AppSettings`.
- Routes that change the real setup, bring data in or reach outside (keys, bank, Gmail, backups, uploads and imports, Shop Local, Cal media, diagnostics) answer 403 in the demo; so does any new one of that kind.
- User-facing messages carry no technical text; the technical reason goes to the log with `console.warn` (`tests/server/diagnostics.test.ts` scans for it).
- PGlite has ONE connection: inside `db.transaction`, query through `tx` — a query on the outer handle there throws.
- Add a page by adding an `AppView` and listing it in `SECTIONS` (`AppHeader.tsx`) — never a new top-level button.
- Anything that tells people to change something in Settings opens it at that section (`setModal({ type: 'settings', section })`, a `SettingsSection` in `SettingsModal.tsx`) with a button — never a path for them to follow.
- Releases go out only from the owner's personal GitHub via `scripts/export-public.sh`; never push or tag for them.

## Key files

The files to find first. Every other file, and the detail behind these, is in [`docs/ARCHITECTURE.md` › Key files](docs/ARCHITECTURE.md#key-files).

| File | Purpose |
| --- | --- |
| `init.sh` / `agent-status.sh` / `quality-sweep.sh` | Bootstrap / state dump / drift sweep |
| `feature_list.json` | Feature registry = work queue + verification checklist |
| `scripts/privateTerms.mjs` | Personal-data guard: no term from the gitignored `.private-terms` may appear in the repo |
| `.github/workflows/security-scan.yml` | Gitleaks, OSV-Scanner, and Semgrep on pull requests, pushes to main, and manual runs |
| `src/types/index.ts` | Canonical shared types (ISODate strings, integer cents) and the `RepoApi` client/server contract |
| `server/migrations/*.sql` | The schema. Forward-only: never edit an applied file, add `NNN_name.sql` |
| `server/server.ts` | `startServer(…)`: database, API, jobs (+ built app) for dev, `npm start` and the desktop app |
| `server/app.ts` | HTTP API: local-only guards, `/api/rpc/:method`, feature routes, error mapping |
| `server/validation.ts` | zod schema per RPC method — the domain invariants at the API boundary |
| `server/repos.ts` | Postgres repositories + legacy import (query conventions in `server/db/client.ts`) |
| `server/db/pglite.ts` | The built-in database |
| `src/db/http.ts` | The only network code in `src/` (`rpc`, `apiRequest`, `ApiError`, `setDemoData`) |
| `src/services/dataService.ts` | Facade hooks use to reach repositories |
| `src/App.tsx` + `src/components/layout/AppHeader.tsx` | Shell and routing (one `AppView` per page); the header and its `SECTIONS` |
| `src/services/recurrence.ts` + `src/services/balance.ts` | Recurrence expansion + exceptions; running-balance math |
| `src/services/planForecast.ts` + `src/services/forecast.ts` | The one forecast composition (`analyzeHistory` → `projectPlan`); month rows that reconcile to the cent |
| `src/services/recurringDetection.ts` + `src/services/paymentMatch.ts` | Recurring proposals + `estimateIrregular`; real payments ↔ expected ones (`reconcile`) |
| `src/services/categories.ts` | The canonical category list (model and pickers) |
| `src/services/descriptionParser.ts` | Bank text → `{ title, method, detail, location }`, display only |
| `server/simplefin.ts` + `simplefinSync.ts` + `bankSync.ts` | SimpleFIN protocol; bank data → accounts/transactions; preview → sync |
| `server/import/` | OFX history import (and Amazon orders) |
| `server/jobs.ts` | Scheduler: syncs, daily alerts and backup, receipt folder, Shop Local |
| `server/ai/models.ts` + `server/ai/clients.ts` | AI service/model in effect; the client for every model call (`job()`) |
| `server/ai/prompts.ts` | The four editable prompts = user's (or built-in) instructions + rules the app always appends |
| `server/ai/descriptionKey.ts` | Privacy boundary: masked description shapes + cache key |
| `server/ai/reportService.ts` + `server/ai/aggregates.ts` | Report run: categorize unseen shapes → compute every figure → model writes the words |
| `server/ai/chat/` | The finance chat: reply loop, lookups (`tools.ts`), `privacy.ts`, prompt |
| `src/services/cal.ts` + `server/cal/` | Cal, the chat's personality, and Cal around the app |
| `server/receipts/` | Receipts: folder, reading (`readReceipt.ts`), matching, products |
| `server/shopLocal/` + `src/services/shopLocal.ts` | Shop Local: lookups, page checks; every figure (pure) |
| `server/alerts/alertService.ts` + `src/services/alerts.ts` | Daily email, budget emails, desktop notice; pure digest builder |
| `server/envFile.ts` | `.env` read/update (atomic, 0600, retried on Windows) |
| `server/demo/` | Demo mode: an invented household in its own in-memory database |
| `desktop/main.ts` + `desktop/shell.ts` | The Electron desktop app; `shell.ts` = its pure decisions |
| `tests/support/backend.ts` | In-process test backend (real API + migrations on PGlite) |

## Domain invariants (violating these corrupts data)

Each rule in short. The full mechanism, limits and history of each are in [`docs/ARCHITECTURE.md` › Domain invariants in full](docs/ARCHITECTURE.md#domain-invariants-in-full) — read the entry before changing code it touches.

**Data**

- **Dates are `"YYYY-MM-DD"` strings** across every boundary — never serialized `Date`s (UTC drift moves transactions across days). Convert via `services/dateUtils.ts`; SQL selects `date` columns as `::text`.
- **Money is integer cents** everywhere internally, signed (credits +, debits −); dollars only at the display edge (`services/money.ts`); never parsed with float multiplication. `bigint` in SQL, mapped with `Number()`.
- **Recurring history is never mutated silently**: "this occurrence only" is a `RecurringException` row (skip/override) keyed by `(ruleId, originalDate)`.
- **Descriptions are parsed for display, never rewritten**: `Transaction.description` keeps the original bank text (dedup and search depend on it); `manual` and lower-case (typed) text isn't parsed. Parser changes ship with an invented fixture.
- **The database is the only store** (PGlite or a Postgres server, both behind `Db`): no browser-side persistence (IndexedDB/localStorage) for app data; one process per data folder; FKs and cascades are real.
- **Accounts arrive through SimpleFIN sync or an OFX file — never typed in by hand.** CSV import (removed 2026-09-21) and hand-made accounts (2026-09-24) went at the user's request — don't re-add either. OFX import returned 2026-09-27; since 2026-10-17 a file may create its own account. Never double-count: the FITID stops re-imports; import and sync skip each other's same-amount rows within `SAME_TRANSACTION_DAYS`.
- **An account's kind follows the bank unless the user chose it** (`kind_source` `user` wins); an inferred kind is re-judged from 90 days of balances (`services/accountKind.ts`), never one day. Threshold warnings need every account in view to hold money.

**AI and privacy**

- **The model never does the math and never sees raw rows.** Figures come from `server/ai/aggregates.ts`; the model gets masked shapes (`descriptionKey`) and aggregates — no ids, account numbers, names or transaction lists. New model inputs go through that boundary and a PRIVACY test (`tests/server/aiReports.test.ts`, `weeklyAssessment.test.ts`). Receipt pictures are the one image sent (always-appended prompt rules + `maskNumbers`).
- **The chat is the one place rows reach the model, and only through `server/ai/chat/privacy.ts`**: date, amount, category, merchant, number-free account names — never ids, account/card numbers or the holder's name. Lookups (`tools.ts`) compute every figure. New fields pass the PRIVACY test in `tests/server/chat.test.ts`; `BUILT_IN_PROMPT`'s accuracy rules beat the user's instructions.
- **Shop Local sends out the product and the town — nothing else, and only once turned on**, through `researchQuery` (`server/shopLocal/privacy.ts`; PRIVACY test in `tests/server/shopLocal.test.ts`). Nothing is looked up while off, without an area, or in the demo. Only what a store's own page shows counts (`pageCheck.ts`); "independent" only on evidence; nothing is "local" by default.
- **Cal's picture is the owner's own and stays here**: only in `cal_media` (never the repo, a fixture or the public export), never sent to any model or service (PRIVACY test in `chat.test.ts`). Cal's lines outside model answers are code, never a model call.
- **`descriptionKey()` exists twice on purpose** (TypeScript and `descriptionKeySql()`): change both; the parity test in `tests/server/search.test.ts` holds them together.
- **One effective-category rule, everywhere**: every query that shows transactions joins `ai_description_categories` and returns `EnrichedTransaction` (`listTransactionsThrough`, `searchTransactions`, `listTransactionsByCategory`; TypeScript twin `reportService.categorize`), or that view silently disagrees with the reports.
- **The user's correction outranks the model, permanently**: `transactions.category` → a user-corrected learned row (`POST /api/ai/corrections`) → the model's row → Uncategorized; categorizing only inserts `ON CONFLICT DO NOTHING`. Keep the prompt's "don't expand truncated words" guidance. A correction for one amount only (`sameAmount`, table `category_amount_rules`) is written onto the rows as their own category by `applyAmountRules` (`server/ai/amountRules.ts`) — every path that adds transactions calls it with the new ids, so a new insert path must too.
- **Report figures are live; only the write-up is stored**: `GET /api/ai/summary` recomputes (no model); `ai_reports` holds the narrative per period and exact account set (`account_ids`, NULL = all).
- **Model calls cost money, so every path is bounded**: only Run analysis, the Monday check-in (opt-in, weekly, cached), new receipt pictures (once per hash), chat questions (`MAX_LOOKUP_ROUNDS`), Shop Local lookups (opt-in, `monthlyLookups`) and post-sync categorizing of unseen shapes (`categorizeAfterImport`, `AUTO_MAX_SHAPES`). Paid-for answers are stored as they arrive; categorizing is serialized. Never on page load or other timers, never in tests (`fakeAi`).
- **AI keys are written by Settings and never read back**: checked (characters, a free model listing) before `updateEnvFile` writes them; no response carries a key. Keys, provider and models come from `.env` only, never the shell (only a valid region falls back). Same for the Gmail app password. Provider errors in the app's own words.
- **Secrets stay server-side**: only in `.env`, read only by `server/`, never `VITE_`-prefixed; API errors never echo unknown exceptions. SimpleFIN allows ~24 requests/day — fetch only on explicit action or the scheduled job (never on mount or timers).

**Forecasting and recurring**

- **A forecast counts the irregular part too, on BOTH sides** (`estimateIrregular()`, spread per day by `buildForecast`). Dropping either side was tried and was off by thousands a month — do not "simplify" it back.
- **Proposals anchor on the slot a payment covered, not the payment date** (due the 10th, paid the 9th → the 10th, or it double-counts), and `reconcile` drops projected occurrences a real payment covered — forecast AND calendar. Regression-tested.
- **A payment matches by payee and cycle, never by size alone.** A payee under another name must also be paid like a bill (`linkRulesToSeries`) — a busy store once took over saved rules and duplicated calendar charges. Size alone only for a rule with no payee (overdue only).
- **Detection proposes; it never saves.** Proposals (negative synthetic ids) are projected; only an explicit action writes a `RecurringRule`. Turned-off proposals (`settings.ignoredRecurring`) are never projected and count as irregular.
- **Every payment is counted once**: a payee a saved rule stands for isn't proposed again, and its payments don't count as irregular too.
- **Projections never double-count**: occurrences only for dates strictly after today (`projectFutureOccurrences`).
- **A cancelled subscription is never projected** (decision 2026-12-13): the settings' `cancelledSubscriptions` is the one record; `services/cancellations.ts` ends the saved rule (in memory) and drops the proposal for that payee series, and its past payments are not averaged in. Every `projectPlan` caller passes `cancelled`, and the calendar applies it too; a charge after cancelling (beyond `LATE_POSTING_DAYS`) means it is still running.
- **An occasion is planned spending, not a bill**: projected everywhere, skipped by anything that assumes a payee (`isOccasion`), taken out of the irregular average (`occasionSpendWithin`). A new consumer of rules decides this explicitly.
- **A savings goal is planned spending too, and happens once**: `isPlanned` for "not a bill"; read goals by date (`goalSpendWithin`, `planGoals`), never `scheduleBetween`. Safe to spend holds a goal's shares back OR counts its spending — never both.
- **A what-if is never saved and never leaks**: Forecast-page state only, reaching the engine only via `projectPlan`'s `whatIf` option; never in `analysis.rules`.
- **A subscription's price rise is a different price on the old rhythm, with the old price not charged again**: one charge over `MAX_UNCONFIRMED_RISE` dearer waits for a second; only `SUBSCRIPTION_CATEGORIES` payees or known services; utilities excluded. Alert keys are stable.

**Email and notifications**

- **Email is sent only by the scheduler or an explicit "Send test email"**, at most one scheduled email a day: the day is claimed (`sending` row, unique index) BEFORE sending; failures retried hourly, ≤ 3. Balances are judged per watched account that holds money. Test sends save nothing and never log to `alert_log`. OAuth asks only for `gmail.send`.
- **A budget's email is its own, and says only that budget**: apart from the daily email, its day claimed in `budget_emails` before sending; empty recipients = the Gmail address, never the daily list (it may go to the person the budget is for).
- **A notification on the computer is beside the email, never instead of it**: `runNoticeOnce` keeps its own memory (`desktop_notices`), remembered before shown, one a day, no model call, not in the demo.
- **The OAuth callback is the one cross-site route** (`GMAIL_CALLBACK_PATH`: exempt from the Sec-Fetch-Site check, never the Host check), guarded by a one-time state + PKCE. Don't widen it; it returns an outcome code, never free text.

**App and UI**

- **It must run on Windows too** (decision 2026-10-17): no bash, Docker or Mac tools on the app's own path (`npm start`, the desktop app); Mac-only features check for their tool; paths through `path`; antivirus-safe writes (`writeEnvFile`).
- **Demo mode never touches the real data**: its own in-memory database, chosen only by a request that says `demo`; switching remounts the client; no bank, email or jobs. Its data is invented and must add up (`tests/server/demo.test.ts`).
- **Components format money only via `useMoney()`** (`components/ui/useMoney.ts`), never `formatCents`; amount inputs use `inputMode="decimal"`.
- **On the calendar a low balance is a warning for today and ahead, never a colour for the past** (the owner's choice, 2026-11-27): `dayWarning` (`src/components/calendar/dayWarning.ts`) is the one rule; a past day is judged only against zero. Don't judge a day anywhere else.
- **Settings saves notify settings readers only** (`notifySettingsChanged`), never the data hooks — turning a proposal off must not reload the whole history.

## Environment

All config is the gitignored root `.env` (template: `.env.example`), read only by `server/` and docker compose — the client has no env vars (`envDir` points away from the root on purpose). Fuller notes per key: [`docs/ARCHITECTURE.md` › Environment keys in full](docs/ARCHITECTURE.md#environment-keys-in-full).

| Key | Purpose |
| --- | --- |
| `BUDGET_DATA_DIR` | Built-in database folder (default `data/` beside `.env`) |
| `BUDGET_DB_PASSWORD` / `BUDGET_DB_PORT` | Optional Docker Postgres, which `init.sh` then starts (port 5439) |
| `DATABASE_URL` | Optional: any Postgres server (wins over the above) |
| `API_PORT` | API server port (default 5180; Vite proxies `/api`) |
| `SIMPLEFIN_SETUP_TOKEN` / `SIMPLEFIN_ACCESS_URL` | Bank sync; Settings › Bank claims the token and keeps only the access URL |
| `SIMPLEFIN_AUTO_SYNC_HOURS` | Default scheduled sync interval (12; `0` disables); `settings.autoSyncHours` wins |
| `AI_PROVIDER` | `anthropic` \| `openai` \| `bedrock`, written by Settings › AI |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | Anthropic key + default model |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | OpenAI key + default model |
| `AWS_BEARER_TOKEN_BEDROCK` | Bedrock API key |
| `AWS_REGION` / `BEDROCK_MODEL_ID` | Bedrock region + default model (`settings.aiModel` overrides any default) |
| `GMAIL_ADDRESS` / `GMAIL_APP_PASSWORD` | Easy email setup: Google app password over Gmail's SMTP |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GMAIL_REFRESH_TOKEN` | Optional send-only OAuth; the token is written by Connect Gmail |
| `APP_URL` | Web app address for email links and the OAuth redirect |
| `BUDGET_HOME` | Folder `npm start` and the desktop app use instead of the per-user one |
| `RECEIPTS_DIR` | Receipt pictures folder (default iCloud Drive/Receipts) |

Web port: `5173` (override with `PORT=… bash init.sh`). Logs: `.dev-server.log`, `.api-server.log`. Data lives in `data/` (built-in) or, with the Docker setup, the Docker volume — **never run `docker compose down -v`** and never delete a data folder you didn't create.

## Common tasks

| Task | Command |
| --- | --- |
| Bootstrap / restart everything | `bash init.sh` (stops only processes running from this folder; anything else on its ports is named, never killed) |
| Run as one program (the built app + API at one address) | `npm run build && npm start` |
| API server only (after server/ edits) | `npm run api` (or `npm run api:watch`) |
| Orient | `bash agent-status.sh` |
| Tests: full / watch / architecture only | `npm test` / `npm run test:watch` / `npm run test:arch` |
| Typecheck | `npm run typecheck` |
| Production build | `npm run build` |
| Move the Docker data into a data folder (once; ask the owner first) | `npm run move-data` (`-- --to <folder>` for another folder) |
| Start / stop the Docker Postgres (optional setup) | `npm run db:up` / `npm run db:down` (never `down -v` — that deletes the data volume) |
| Add a schema change | new `server/migrations/NNN_name.sql`; applied on next API start and in every test run |
| psql shell (Docker setup) | `npm run db:psql` — the built-in database is held by the running API; see counts with `bash agent-status.sh` |
| Drift sweep | `bash quality-sweep.sh` |
| Validate feature registry | `node scripts/validate-features.mjs` |
| Check for personal data | `node scripts/privateTerms.mjs` (needs a local `.private-terms`) |
| Publish a shareable snapshot | `bash scripts/export-public.sh [dir]` — then review and commit there |

## Testing requirements

Every change ships with tests in the same change — this is binding:

- **New functionality**: tests exercise the new paths; the feature is not done until they pass.
- **Modified functionality**: update/add tests for the changed behavior; fix broken tests to match the new intent — delete one only if its feature was removed.
- **Bug fixes**: write the regression test first (it must fail), then fix.
- **Refactors**: existing tests keep passing; if not, behavior changed and needs tests proving the new behavior.
- Unit tests for functions/services; integration tests when a change spans layers; architecture tests when module boundaries or dependency patterns change. Run `npm test` after every change and before marking a feature done.

Pre-commit (`.githooks/pre-commit`, wired by `init.sh`) blocks: type errors, failing tests, `console.log`/`debugger` in staged files, invalid `feature_list.json`, and private terms in staged lines.

Tests need neither Docker nor the network: `tests/setup.ts` routes `fetch('/api/…')` to the real API in-process on **PGlite** and blocks every other URL. Fakes: `simplefinUpstream`, `googleUpstream`, `smtpUpstream`, `bedrockUpstream`, `fakeAi` (a chat test scripts `converse`), `receiptsInbox`; clocks `alertClock`, `aiClock`. Assert on stored data with `db` from `tests/support/testDb.ts`.

Two rules the suite depends on:

- **A test must pass on every day of the year.** Fixtures built from `todayISO()` must not depend on where month or weekend boundaries fall (space payments 30 days apart, pick due days ≤ 28) — or sweep: several tests run a detector over all 365 start dates. A test that only fails on the 30th breaks the pre-commit hook for everyone that day.
- **Invented data only.** Names, amounts and places in fixtures are made up ("Acme Corp", "Northwind Card", "Phone Co", towns like "Maple Groves, KS"); never copy the user's statements, balances, employer or lenders into a test, a comment or a prompt. The project is shared publicly (`scripts/export-public.sh`), and the pre-commit hook rejects any line containing a term from the owner's gitignored `.private-terms`. Well-known national and regional brands (Netflix, Hy-Vee) are fine; the owner's towns, local businesses, lenders and account numbers are not.

Test layout: service unit tests beside code in `__tests__/`; client-repository tests in `tests/db/`; server tests in `tests/server/`; UI tests in `tests/ui/` (jsdom + Testing Library; navigate with `tests/support/navigate.ts`); architecture tests in `tests/architecture/`.

## Deep docs

- `docs/ARCHITECTURE.md` — file by file: what each file does and why, the full mechanism and history behind each domain invariant, every environment key in full
- `README.md` — the guide for people using the app: getting it, the desktop app, every feature, their data (no developer detail — keep it that way)
- `docs/DEVELOPING.md` — setup from source, the desktop app's development and installers, releases (CI, signing, the draft-release flow), configuring by hand, where the data lives (technical), the layer architecture
- `claude-progress.txt` — session-to-session handoff log (append, never rewrite)

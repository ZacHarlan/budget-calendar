#!/usr/bin/env bash
# Observable state: one-screen orientation dump for agents. Read-only.
set -uo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-5173}"
URL="http://localhost:${PORT}"

# Service
if curl -fsS -o /dev/null --max-time 2 "${URL}" 2>/dev/null; then
  PID="$(lsof -ti "tcp:${PORT}" | head -1)"
  echo "SERVICE   ✅ running on ${URL} (PID ${PID:-?})"
else
  echo "SERVICE   ❌ not responding on ${URL}  → run: bash init.sh"
fi

# Persistence: the API server (server/main.ts) holds the database — built in
# (a data folder) or a Postgres server — so its counts come from the API.
API_PORT="${API_PORT:-5180}"
if curl -fs -o /dev/null "http://127.0.0.1:${API_PORT}/api/health" 2>/dev/null; then
  echo "API       ✅ healthy on http://127.0.0.1:${API_PORT} (log: .api-server.log)"
  DATA="$(curl -fs "http://127.0.0.1:${API_PORT}/api/status" 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const d = JSON.parse(s);
        const kind = d.database === "postgres" ? "Postgres server" : "built-in (data folder)";
        const sync = d.lastSync ? `${d.lastSync.at} (${d.lastSync.status})` : "never";
        console.log(`${kind} — ${d.accounts} accounts · ${d.transactions} transactions · ${d.rules} rules · last bank sync: ${sync}`);
      } catch { console.log("status unavailable"); }
    });')"
  echo "DATA      ✅ ${DATA}"
else
  echo "API       ❌ not responding on :${API_PORT} — run: bash init.sh"
  echo "DATA      ❓ unknown while the API is down"
fi

# Git
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  BRANCH="$(git symbolic-ref --short -q HEAD || git rev-parse --short HEAD 2>/dev/null || echo '?')"
  COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo 'no commits')"
  DIRTY="$(git status --porcelain | wc -l | tr -d ' ')"
  echo "GIT       ${BRANCH} @ ${COMMIT}  | ${DIRTY} dirty files"
else
  echo "GIT       ❌ not a git repository"
fi

# Feature registry
if SUMMARY="$(node scripts/validate-features.mjs --summary 2>/dev/null)"; then
  echo "FEATURES  ${SUMMARY}"
else
  echo "FEATURES  ❌ feature_list.json invalid → node scripts/validate-features.mjs"
fi

# Build health
if npx tsc --noEmit -p tsconfig.json >/dev/null 2>&1; then
  echo "BUILD     ✅ typecheck clean"
else
  echo "BUILD     ❌ type errors → npm run typecheck"
fi

#!/usr/bin/env bash
# Deterministic bootstrap: zero → API server (with its database) + dev server, idempotently.
# The database is built in (a folder, data/) unless .env asks for a Postgres server.
# Usage: bash init.sh   (safe to run repeatedly)
set -euo pipefail
cd "$(dirname "$0")"

# Exported: Vite serves on it, and the API builds email links from it.
export PORT="${PORT:-5173}"
export API_PORT="${API_PORT:-5180}"
URL="http://localhost:${PORT}"
API_URL="http://127.0.0.1:${API_PORT}/api/health"
LOG=".dev-server.log"
PID_FILE=".dev-server.pid"
API_LOG=".api-server.log"
API_PID_FILE=".api-server.pid"

echo "▶ init.sh — Budget Calendar (port ${PORT})"

# 1. Stop the previous run — only processes running from THIS folder (the ones
#    it started, from the PID files, and its servers on our ports). Anything else
#    on those ports is someone else's: it is named, never killed.
REPO="$(pwd -P)"
ours() {
  [ -n "$1" ] && kill -0 "$1" 2>/dev/null || return 1
  [ "$(lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)" = "${REPO}" ]
}
CANDIDATES="$(cat "${PID_FILE}" "${API_PID_FILE}" 2>/dev/null || true)
$(for P in "${PORT}" "${API_PORT}"; do lsof -ti "tcp:${P}" -sTCP:LISTEN 2>/dev/null || true; done)"
STOPPED=""
for pid in $(echo "${CANDIDATES}" | sort -u); do
  if ours "${pid}"; then kill "${pid}" 2>/dev/null && STOPPED="${STOPPED} ${pid}"; fi
done
if [ -n "${STOPPED}" ]; then
  echo "  stopping the previous run:${STOPPED}"
  # The API lets AI work already paid for finish first (up to 20 s); then whatever is left is forced.
  ALIVE="${STOPPED}"
  for _ in $(seq 1 25); do
    ALIVE=""
    for pid in ${STOPPED}; do kill -0 "${pid}" 2>/dev/null && ALIVE="${ALIVE} ${pid}"; done
    [ -z "${ALIVE}" ] && break
    sleep 1
  done
  for pid in ${ALIVE}; do kill -9 "${pid}" 2>/dev/null || true; done
fi
rm -f "${PID_FILE}" "${API_PID_FILE}"
for P in "${PORT}" "${API_PORT}"; do
  OTHER="$(lsof -ti "tcp:${P}" -sTCP:LISTEN 2>/dev/null | head -1 || true)"
  if [ -n "${OTHER}" ]; then
    echo "❌ Port ${P} is in use by another program (PID ${OTHER}: $(ps -p "${OTHER}" -o comm= 2>/dev/null || echo '?')). Close it, or use other ports: PORT=… API_PORT=… bash init.sh"
    exit 1
  fi
done

# 2. Install dependencies only when the lockfile is newer than the last install.
#    npm ci empties node_modules first — through a link, that would empty the
#    folder it points to (another checkout's packages), so a link is refused.
if [ -L node_modules ]; then
  echo "❌ node_modules is a link to another folder; installing here would empty that folder. Remove the link (rm node_modules) and re-run."
  exit 1
fi
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "  installing dependencies (npm ci)…"
  npm ci --no-audit --no-fund
else
  echo "  dependencies up to date"
fi

# 3. Wire the repo-local git hooks (idempotent).
if [ -d .git ]; then
  git config core.hooksPath .githooks
  echo "  git hooks → .githooks/"
fi

# 4. Secrets file + the database. The built-in database needs nothing started:
#    it lives in a folder (data/, or BUDGET_DATA_DIR). Docker's Postgres
#    (docker-compose.yml) is started only when .env sets BUDGET_DB_PASSWORD;
#    DATABASE_URL points at a Postgres server someone else runs.
if [ ! -f .env ]; then
  cp .env.example .env
  echo "  created .env from .env.example"
fi
chmod 600 .env
env_value() { grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true; }
if [ -n "${DATABASE_URL:-$(env_value DATABASE_URL)}" ]; then
  DB_NOTE="Postgres server from DATABASE_URL"
elif [ -n "${BUDGET_DB_PASSWORD:-$(env_value BUDGET_DB_PASSWORD)}" ]; then
  if ! docker info >/dev/null 2>&1; then
    echo "❌ Docker is not running — this setup keeps its data in Postgres (docker-compose.yml, BUDGET_DB_PASSWORD in .env). Start Docker and re-run."
    exit 1
  fi
  echo "  starting Postgres (docker compose)…"
  docker compose up -d --wait >/dev/null
  echo "  postgres healthy on 127.0.0.1:${BUDGET_DB_PORT:-5439}"
  DB_NOTE="Postgres in Docker"
else
  DATA_DIR="${BUDGET_DATA_DIR:-$(env_value BUDGET_DATA_DIR)}"
  DB_NOTE="built-in database in ${DATA_DIR:-data}/"
  echo "  database: ${DB_NOTE} (no Docker needed)"
fi

# 5. Start the API server (runs migrations on boot) and wait for health.
nohup npm run api >"${API_LOG}" 2>&1 &
API_PID=$!
echo "${API_PID}" >"${API_PID_FILE}"
echo -n "  waiting for API ${API_URL} "
API_UP=0
for _ in $(seq 1 30); do
  if curl -fs -o /dev/null "${API_URL}" 2>/dev/null; then API_UP=1; break; fi
  echo -n "."
  sleep 1
done
echo ""
if [ "${API_UP}" -ne 1 ]; then
  echo "❌ API server failed to become healthy within 30s. Last log lines:"
  tail -20 "${API_LOG}"
  exit 1
fi
# Remember the server itself too (npm starts it as a child), so the next run stops exactly it.
lsof -ti "tcp:${API_PORT}" -sTCP:LISTEN >>"${API_PID_FILE}" 2>/dev/null || true

# 6. Start the dev server in the background.
nohup npm run dev >"${LOG}" 2>&1 &
APP_PID=$!
echo "${APP_PID}" >"${PID_FILE}"

# 7. Health-check: wait for the dev server root to return 200.
echo -n "  waiting for ${URL} "
for _ in $(seq 1 60); do
  if curl -fs -o /dev/null "${URL}" 2>/dev/null; then
    lsof -ti "tcp:${PORT}" -sTCP:LISTEN >>"${PID_FILE}" 2>/dev/null || true
    echo ""
    echo "✅ Up — ${URL} (web PID ${APP_PID}, API PID ${API_PID} on :${API_PORT}, ${DB_NOTE})"
    exit 0
  fi
  echo -n "."
  sleep 1
done

echo ""
echo "❌ Dev server failed to become healthy within 60s. Last log lines:"
tail -20 "${LOG}"
exit 1

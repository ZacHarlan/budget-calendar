#!/usr/bin/env bash
# Snapshot of this repository for sharing: the committed tree with NO history,
# in a separate git repo (default ../budget-calendar-public). This repo's
# history and its session log stay private; the snapshot gets a fresh log.
# Refuses to finish if any term in .private-terms appears anywhere in the
# snapshot (no exclusions). Stages the result; committing is left to you, under
# the identity you publish with.
#
#   bash scripts/export-public.sh [target-dir]
set -euo pipefail

SRC="$(git rev-parse --show-toplevel)"
TARGET="${1:-${SRC}/../budget-calendar-public}"
mkdir -p "${TARGET}"
TARGET="$(cd "${TARGET}" && pwd -P)"

if [ "${TARGET}" = "$(cd "${SRC}" && pwd -P)" ]; then
  echo "❌ the target is this repository" >&2
  exit 1
fi
if [ -n "$(git -C "${SRC}" status --porcelain)" ]; then
  echo "❌ commit or stash your changes first — the snapshot is taken from HEAD" >&2
  exit 1
fi
if [ ! -f "${SRC}/.private-terms" ]; then
  echo "❌ no .private-terms — without it nothing checks the snapshot for personal data" >&2
  exit 1
fi
# Only ever clear a folder that is empty or is already the public repo.
if [ -n "$(ls -A "${TARGET}")" ] && [ ! -f "${TARGET}/.budget-calendar-public" ]; then
  echo "❌ ${TARGET} is not empty and is not a previous export — pick another folder" >&2
  exit 1
fi

[ -d "${TARGET}/.git" ] || git -C "${TARGET}" init -q -b main
find "${TARGET}" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
git -C "${SRC}" archive HEAD | tar -x -C "${TARGET}"
touch "${TARGET}/.budget-calendar-public"

cat > "${TARGET}/claude-progress.txt" <<'EOF'
Budget Calendar — session log (append, never rewrite)
======================================================

Each working session appends what it did, what it verified and what is next,
so the next session (human or AI agent) can pick up from here. Start with
AGENTS.md.
EOF

echo "privacy ▸ checking the whole snapshot"
node "${SRC}/scripts/privateTerms.mjs" --root "${TARGET}" --terms "${SRC}/.private-terms" --no-excludes

git -C "${TARGET}" add -A
echo "✅ snapshot of $(git -C "${SRC}" rev-parse --short HEAD) staged in ${TARGET}"
echo "   review it, then commit under the identity you publish with, e.g.:"
echo "   git -C \"${TARGET}\" -c user.name='…' -c user.email='…' commit -m 'Budget Calendar'"

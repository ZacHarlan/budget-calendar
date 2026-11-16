#!/usr/bin/env bash
# Garbage collection: find architecture drift, dead code, debug artifacts,
# stale docs, and invalid config. Exits non-zero if anything is off.
set -uo pipefail
cd "$(dirname "$0")"

ISSUES=0
step() { echo ""; echo "── $1"; }

step "Architecture tests"
if npx vitest run tests/architecture --reporter=dot >/dev/null 2>&1; then
  echo "✅ layer rules hold (tests/architecture/layers.test.ts)"
else
  echo "❌ architecture violations — run: npm run test:arch"
  ISSUES=$((ISSUES + 1))
fi

step "feature_list.json integrity"
if node scripts/validate-features.mjs; then :; else ISSUES=$((ISSUES + 1)); fi

step "Debug artifacts in src/"
ARTIFACTS="$(grep -rn --include='*.ts' --include='*.tsx' -E 'console\.(log|debug)|(^|[^.[:alnum:]_])debugger([^[:alnum:]_]|$)' src/ || true)"
if [ -n "${ARTIFACTS}" ]; then
  echo "❌ debug artifacts found:"
  echo "${ARTIFACTS}"
  ISSUES=$((ISSUES + 1))
else
  echo "✅ no console.log/debugger in src/"
fi

step "Dead exports"
if node scripts/find-dead-exports.mjs; then :; else ISSUES=$((ISSUES + 1)); fi

step "Personal data (.private-terms)"
if node scripts/privateTerms.mjs; then :; else ISSUES=$((ISSUES + 1)); fi

step "Documentation freshness (>30 days stale)"
STALE="$(find . -maxdepth 1 -name '*.md' -mtime +30 2>/dev/null; find docs -name '*.md' -mtime +30 2>/dev/null || true)"
if [ -n "${STALE}" ]; then
  echo "⚠️  docs not touched in >30 days (review for drift):"
  echo "${STALE}"
  ISSUES=$((ISSUES + 1))
else
  echo "✅ all markdown docs touched within 30 days"
fi

echo ""
if [ "${ISSUES}" -gt 0 ]; then
  echo "❌ quality-sweep: ${ISSUES} issue group(s) found"
  exit 1
fi
echo "✅ quality-sweep: clean"

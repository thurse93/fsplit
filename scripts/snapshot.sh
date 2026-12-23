#!/usr/bin/env bash
set -euo pipefail

# Always run from the repo root, regardless of the subdirectory the script is invoked from.
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

OUTPUT_FILE="repo_snapshot.md"

# Warn about uncommitted changes (per Definition of Done, only snapshot after committing).
if [[ -n "$(git status --porcelain)" ]]; then
  echo "⚠️  Hinweis: Es gibt noch uncommittete Änderungen im Repository."
  echo "    Gemäß docs/ARBEITSWEISE.md sollte der Snapshot erst nach Test & Commit erstellt werden."
  echo ""
fi

# Excluded patterns (in addition to .gitignore and Repomix defaults):
# - docs/** is intentionally INCLUDED (single-file model: specs, workflow, roadmap + code together).
# - repo_snapshot.md: prevents self-inclusion on subsequent runs.
# - Lockfiles, local databases, build artifacts, and secrets.
IGNORE_PATTERNS="${OUTPUT_FILE},**/package-lock.json,**/pnpm-lock.yaml,**/yarn.lock,go.sum,*.db,*.sqlite,*.sqlite3,**/dist/**,build/**,coverage/**,.env,.env.*"

repomix \
  --style markdown \
  --output "$OUTPUT_FILE" \
  --ignore "$IGNORE_PATTERNS"

COMMIT_HASH="$(git rev-parse --short HEAD 2>/dev/null || echo 'kein Commit')"
FILE_SIZE="$(du -h "$OUTPUT_FILE" | cut -f1)"

echo ""
echo "✅ Snapshot erstellt: ${REPO_ROOT}/${OUTPUT_FILE} (${FILE_SIZE}, Stand: ${COMMIT_HASH})"
echo "👉 Nächster Schritt: Alte Quelle '${OUTPUT_FILE}' im Gemini Notebook durch diese Datei ersetzen."
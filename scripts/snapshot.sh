#!/usr/bin/env bash
set -euo pipefail

# Immer vom Repo-Root aus ausführen, egal aus welchem Unterordner das Skript gestartet wird
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

OUTPUT_FILE="repo_snapshot.md"

# Hinweis bei uncommitteten Änderungen (gemäß Definition of Done erst nach Commit snapshotten)
if [[ -n "$(git status --porcelain)" ]]; then
  echo "⚠️  Hinweis: Es gibt noch uncommittete Änderungen im Repository."
  echo "    Gemäß docs/00_Arbeitsweise.md sollte der Snapshot erst nach Test & Commit erstellt werden."
  echo ""
fi

# Ausgeschlossene Muster (zusätzlich zu .gitignore und Repomix-Defaults):
# - docs/** wird bewusst MITGENOMMEN (1-Datei-Modell: Specs, Arbeitsweise, Roadmap + Code zusammen)
# - repo_snapshot.md: verhindert Selbst-Einbindung beim nächsten Lauf
# - Lockfiles, lokale Datenbanken, Build-Artefakte und Secrets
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

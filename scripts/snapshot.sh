#!/usr/bin/env bash
set -euo pipefail

# Always run from the repo root, regardless of the subdirectory the script is invoked from.
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

OUT_DIR="snapshots"
WARN_KB=100

# Base exclusions applied to every snapshot (in addition to .gitignore and Repomix defaults).
BASE_IGNORE="${OUT_DIR}/**,repo_snapshot.md,**/package-lock.json,**/pnpm-lock.yaml,**/yarn.lock,go.sum,*.db,*.sqlite,*.sqlite3,**/dist/**,build/**,coverage/**,.env,.env.*"

# Test files are excluded from standard code snapshots to keep context focused.
TEST_IGNORE="**/*_test.go,**/*.test.ts,**/*.test.tsx,**/*.spec.ts"

# Active UI focus files for the current work package (update per task in docs/roadmap.md,
# or override temporarily via UI_FOCUS_INCLUDE="..." ./scripts/snapshot.sh web_ui_focus).
# Current package: Phase 4 – PWA-Offline-Härtung
UI_FOCUS_INCLUDE="\
web/package.json,\
web/index.html,\
web/vite.config.ts,\
web/public/**,\
web/src/main.tsx,\
web/src/App.tsx,\
web/src/context/appContext.tsx,\
web/src/hooks/useAnnouncement.ts,\
web/src/hooks/announcementController.ts,\
web/src/screens/HomeScreen.tsx,\
web/src/screens/GroupScreen.tsx,\
web/playwright.config.*,\
web/e2e/**,\
e2e/**"

# Default profiles generated when no arguments are passed.
DEFAULT_PROFILES=(meta specs spec_ui backend web_core web_core_api web_ui_shared web_ui_focus)

usage() {
  cat <<'EOF'
Verwendung: ./scripts/snapshot.sh [profil ...]

Profile:
  all            Standard-Snapshots erzeugen (meta, specs, spec_ui, backend, web_core, web_core_api, web_ui_shared, web_ui_focus)
  meta           Arbeitsweise, Roadmap, Makefile, Repo-/Build-/Lint-Configs + Datei-Index
  specs          Alle Fach-Spezifikationen (architecture.md, protocol.md, ui.md)
  spec_ui        Nur UI-Spezifikation (docs/ui.md) – schlank für Phase 4
  backend        Go-Backend (cmd/, internal/, web/embed.go) ohne Tests
  web_core       Frontend-Kernlogik (crypto/, domain/, storage/, sync/) im Volltext ohne Tests
  web_core_api   Frontend-Kernlogik komprimiert via --compress (nur Signaturen & Typen)
  web_ui_shared  Gemeinsame UI-Basis (Shell, BottomSheet, Icons, App/Context, CSS, i18n-Plumbing & en.ts; ohne Screens/Feature-Sheets/de.ts)
  web_ui_focus   Aktive UI-Fokusdateien für das laufende Arbeitspaket (UI_FOCUS_INCLUDE)
  web_ui         Gesamte Frontend-UI im Volltext (nur bei Bedarf, z. B. Phase 5 / Gesamt-Review)
  web_i18n       Beide Sprachdateien en.ts & de.ts (nur bei Bedarf für Übersetzungs-Audits)
  e2e            Playwright-E2E-Tests & Konfiguration (nur bei Bedarf)

Beispiele:
  ./scripts/snapshot.sh
  ./scripts/snapshot.sh meta web_ui_shared web_ui_focus
  UI_FOCUS_INCLUDE="web/src/screens/GroupScreen.tsx" ./scripts/snapshot.sh web_ui_focus
  ./scripts/snapshot.sh e2e
EOF
}

profile_hint() {
  case "$1" in
    meta)          echo "immer im Notebook (nach jedem Commit ersetzen)" ;;
    specs)         echo "Phase 1–3 / bei Protokoll- & Architekturfragen" ;;
    spec_ui)       echo "Phase 4: schlanke UI-Spec statt specs.md" ;;
    backend)       echo "nur bei Backend-/Phase-5-Arbeit" ;;
    web_core)      echo "Phase 3: Volltext ohne Tests" ;;
    web_core_api)  echo "Phase 4: komprimierte Signaturen/Typen" ;;
    web_ui_shared) echo "Phase 4: gemeinsame UI-Basis + en.ts (ohne de.ts & Screens)" ;;
    web_ui_focus)  echo "Phase 4: nur aktive Dateien des aktuellen Pakets" ;;
    web_ui)        echo "nur bei Bedarf: gesamte UI im Volltext" ;;
    web_i18n)      echo "nur bei Bedarf: en.ts + de.ts" ;;
    e2e)           echo "Phase 5: nur bei E2E-Testarbeit" ;;
    *)             echo "" ;;
  esac
}

generate_snapshot() {
  local name="$1"
  local include_patterns="$2"
  local extra_ignore="$3"
  local compress_flag="$4"
  local output_file="${OUT_DIR}/${name}.md"

  local ignore_patterns="$BASE_IGNORE"
  if [[ -n "$extra_ignore" ]]; then
    ignore_patterns="${ignore_patterns},${extra_ignore}"
  fi

  local args=(
    --style markdown
    --no-file-summary
    --output "$output_file"
    --include "$include_patterns"
    --ignore "$ignore_patterns"
  )

  if [[ "$compress_flag" == "compress" ]]; then
    args+=(--compress)
  fi

  repomix "${args[@]}" >/dev/null

  # Append the full git-tracked file list to meta.md so the entire repo structure remains visible
  # even when individual code layers are omitted from the notebook.
  if [[ "$name" == "meta" ]]; then
    {
      echo ""
      echo "## Full Repository File Index (git ls-files)"
      echo '```text'
      git ls-files
      echo '```'
    } >> "$output_file"
  fi
}

run_profile() {
  local profile="$1"
  case "$profile" in
    meta)
      generate_snapshot \
        "meta" \
        "docs/ARBEITSWEISE.md,docs/roadmap.md,Makefile,.gitignore,lefthook.yml,README.md,Dockerfile*,Containerfile*,.dockerignore,go.mod,web/package.json,web/tsconfig.json,web/vite.config.ts,web/.prettierrc,web/eslint.config.js,scripts/snapshot.sh" \
        "" \
        "full"
      ;;
    specs)
      generate_snapshot \
        "specs" \
        "docs/architecture.md,docs/protocol.md,docs/ui.md" \
        "" \
        "full"
      ;;
    spec_ui)
      # Focused UI specification for Phase 4 (avoids loading backend/SQLite/crypto spec sections).
      generate_snapshot \
        "spec_ui" \
        "docs/ui.md" \
        "" \
        "full"
      ;;
    backend)
      generate_snapshot \
        "backend" \
        "cmd/**,internal/**,web/embed.go" \
        "$TEST_IGNORE" \
        "full"
      ;;
    web_core)
      generate_snapshot \
        "web_core" \
        "web/src/crypto/**,web/src/domain/**,web/src/storage/**,web/src/sync/**" \
        "$TEST_IGNORE" \
        "full"
      ;;
    web_core_api)
      generate_snapshot \
        "web_core_api" \
        "web/src/crypto/**,web/src/domain/**,web/src/storage/**,web/src/sync/**" \
        "$TEST_IGNORE" \
        "compress"
      ;;
    web_ui_shared)
      # Shared UI primitives, app/context/routing plumbing, CSS, and English i18n keys
      # (excludes screens, feature sheets/dialogs, de.ts, core modules, tests, and currencies.ts).
      generate_snapshot \
        "web_ui_shared" \
        "web/index.html,web/src/*.ts,web/src/*.tsx,web/src/*.css,web/src/components/AppShell.tsx,web/src/components/BottomSheet.tsx,web/src/components/Icons.tsx,web/src/context/**,web/src/state/**,web/src/hooks/**,web/src/routing/**,web/src/utils/**,web/src/i18n/**" \
        "${TEST_IGNORE},web/src/i18n/de.ts" \
        "full"
      ;;
    web_ui_focus)
      # Full text of only the UI files actively modified in the current work package.
      generate_snapshot \
        "web_ui_focus" \
        "$UI_FOCUS_INCLUDE" \
        "$TEST_IGNORE" \
        "full"
      ;;
    web_ui)
      # Full UI snapshot (on demand only; prefer web_ui_shared + web_ui_focus during Phase 4).
      generate_snapshot \
        "web_ui" \
        "web/index.html,web/src/**" \
        "${TEST_IGNORE},web/src/crypto/**,web/src/domain/**,web/src/storage/**,web/src/sync/**,**/currencies.ts" \
        "full"
      ;;
    web_i18n)
      # Both translation dictionaries (on demand for translation audits or key refactorings).
      generate_snapshot \
        "web_i18n" \
        "web/src/i18n/en.ts,web/src/i18n/de.ts" \
        "" \
        "full"
      ;;
    e2e)
      generate_snapshot \
        "e2e" \
        "web/e2e/**,web/playwright.config.ts" \
        "" \
        "full"
      ;;
    *)
      echo "❌ Unbekanntes Snapshot-Profil: ${profile}" >&2
      echo "" >&2
      usage >&2
      exit 1
      ;;
  esac
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

# Warn about uncommitted changes (per Definition of Done, only snapshot after committing).
if [[ -n "$(git status --porcelain)" ]]; then
  echo "⚠️  Hinweis: Es gibt noch uncommittete Änderungen im Repository."
  echo "    Gemäß docs/ARBEITSWEISE.md sollten Snapshots erst nach Test & Commit erstellt werden."
  echo ""
fi

mkdir -p "$OUT_DIR"

PROFILES=()
if [[ $# -eq 0 ]]; then
  PROFILES=("${DEFAULT_PROFILES[@]}")
else
  for arg in "$@"; do
    if [[ "$arg" == "all" ]]; then
      PROFILES=("${DEFAULT_PROFILES[@]}")
    else
      PROFILES+=("$arg")
    fi
  done
fi

for profile in "${PROFILES[@]}"; do
  run_profile "$profile"
done

COMMIT_HASH="$(git rev-parse --short HEAD 2>/dev/null || echo 'kein Commit')"

echo "✅ Snapshots erstellt (Stand: ${COMMIT_HASH}):"
for profile in "${PROFILES[@]}"; do
  file="${OUT_DIR}/${profile}.md"
  size_bytes="$(wc -c < "$file" | tr -d ' ')"
  size_kb="$(( (size_bytes + 1023) / 1024 ))"
  hint="$(profile_hint "$profile")"
  warn=""
  if (( size_kb > WARN_KB )); then
    warn="  ⚠️ > ${WARN_KB} KB"
  fi
  printf "   %-30s %4d KB   (%s)%s\n" "$file" "$size_kb" "$hint" "$warn"
done

echo ""
echo "👉 Nächster Schritt: Nur die geänderten aktiven Snapshot-Dateien (siehe docs/roadmap.md) im Gemini Notebook ersetzen."
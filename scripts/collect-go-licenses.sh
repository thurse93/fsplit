#!/bin/sh
set -eu

# Collects LICENSE/NOTICE/COPYING files for all third-party Go modules
# linked into ./cmd/fsplit (plus the Go standard library license).
OUT="${1:-build/THIRD_PARTY_NOTICES_GO.txt}"
mkdir -p "$(dirname "$OUT")"

RAW_TMP="$(mktemp)"
OUT_TMP="$(mktemp)"
trap 'rm -f "$RAW_TMP" "$OUT_TMP"' EXIT

{
  printf 'Third-Party Notices (Go Dependencies)\n'
  printf '=====================================\n'
} > "$OUT_TMP"

GOROOT_DIR="$(go env GOROOT)"
if [ -f "$GOROOT_DIR/LICENSE" ]; then
  {
    printf '\n================================================================================\n'
    printf 'Go Standard Library (%s) (LICENSE)\n' "$(go env GOVERSION)"
    printf '================================================================================\n\n'
    cat "$GOROOT_DIR/LICENSE"
    printf '\n'
  } >> "$OUT_TMP"
fi

go list -deps -f '{{if and .Module (not .Module.Main)}}{{.Module.Path}}{{if .Module.Version}}@{{.Module.Version}}{{end}}{{"\t"}}{{.Module.Dir}}{{end}}' ./cmd/fsplit > "$RAW_TMP"

TAB="$(printf '\t')"
LC_ALL=C sort -u "$RAW_TMP" | while IFS="$TAB" read -r mod dir; do
  [ -n "$mod" ] && [ -n "$dir" ] && [ -d "$dir" ] || continue
  found=0
  for file in "$dir"/*; do
    [ -f "$file" ] || continue
    base="$(basename "$file")"
    lower="$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]')"
    case "$lower" in
      license*|licence*|notice*|copying*|patents*)
        found=1
        {
          printf '\n================================================================================\n'
          printf '%s (%s)\n' "$mod" "$base"
          printf '================================================================================\n\n'
          cat "$file"
          printf '\n'
        } >> "$OUT_TMP"
        ;;
    esac
  done
  if [ "$found" -eq 0 ]; then
    printf 'warning: no license file found for %s in %s\n' "$mod" "$dir" >&2
  fi
done

chmod 0644 "$OUT_TMP"
mv "$OUT_TMP" "$OUT"
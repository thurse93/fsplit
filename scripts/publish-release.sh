#!/bin/bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <candidate-run-id> <candidate-attempt>" >&2
  exit 2
fi

run_id="$1"
attempt="$2"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
default_branch="${DEFAULT_BRANCH:?DEFAULT_BRANCH is required}"
image_name="${IMAGE_NAME:?IMAGE_NAME is required}"
candidate_workflow="${CANDIDATE_WORKFLOW:-.github/workflows/release-candidate.yml}"

if [[ ! "$run_id" =~ ^[0-9]+$ || ! "$attempt" =~ ^[0-9]+$ ]]; then
  echo "Candidate run ID and attempt must be positive integers." >&2
  exit 1
fi

proof_dir="$(mktemp -d)"
asset_dir="$(mktemp -d)"
trap 'rm -rf "$proof_dir" "$asset_dir"' EXIT

run_json="$proof_dir/candidate-run.json"
gh api "repos/$repo/actions/runs/$run_id" > "$run_json"

jq -e \
  --arg repo "$repo" \
  --arg branch "$default_branch" \
  --arg workflow "$candidate_workflow" \
  --argjson attempt "$attempt" \
  '
    .repository.full_name == $repo and
    .event == "workflow_dispatch" and
    .status == "completed" and
    .conclusion == "success" and
    .head_branch == $branch and
    (.run_attempt | tonumber) == $attempt and
    (.path == $workflow)
  ' "$run_json" >/dev/null || {
  echo "Candidate run is missing, unsuccessful, belongs to another branch/workflow, or is not the requested attempt." >&2
  exit 1
}

artifact_name="candidate-proof-$run_id-$attempt"
artifact_json="$proof_dir/artifacts.json"
gh api "repos/$repo/actions/runs/$run_id/artifacts?per_page=100" > "$artifact_json"

artifact_id="$(jq -r --arg name "$artifact_name" '
  .artifacts[] | select(.name == $name and .expired == false) | .id
' "$artifact_json" | head -n 1)"

if [[ -z "$artifact_id" ]]; then
  echo "Candidate proof artifact '$artifact_name' is missing or expired." >&2
  exit 1
fi

gh api "repos/$repo/actions/artifacts/$artifact_id/zip" > "$proof_dir/proof.zip"
unzip -q "$proof_dir/proof.zip" -d "$proof_dir/unpacked"

proof="$proof_dir/unpacked/candidate-proof.json"
if [[ ! -f "$proof" ]]; then
  echo "Candidate proof does not contain candidate-proof.json." >&2
  exit 1
fi

jq -e \
  --arg repo "$repo" \
  --argjson run_id "$run_id" \
  --argjson attempt "$attempt" \
  '
    (.repository == $repo) and
    (.workflow == "Release Candidate") and
    (.workflow_run_id | tonumber) == $run_id and
    (.attempt | tonumber) == $attempt and
    (.commit | test("^([0-9a-f]{40}|[0-9a-f]{64})$")) and
    (.version | test("^v(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$")) and
    (.manifest_digest | test("^sha256:[0-9a-f]{64}$")) and
    (.staging_tag | test("^staging-[0-9]+-[0-9]+$"))
  ' "$proof" >/dev/null || {
  echo "Candidate proof has an invalid structure or identifier." >&2
  exit 1
}

commit="$(jq -r '.commit' "$proof")"
version="$(jq -r '.version' "$proof")"
digest="$(jq -r '.manifest_digest' "$proof")"
staging_tag="$(jq -r '.staging_tag' "$proof")"

run_commit="$(jq -r '.head_sha' "$run_json")"
if [[ "$commit" != "$run_commit" ]]; then
  echo "Candidate proof commit does not match the successful workflow run." >&2
  exit 1
fi

proof_run="$(jq -r '.workflow_run_id' "$proof")"
proof_attempt="$(jq -r '.attempt' "$proof")"
proof_ref="$(jq -r '.image_reference' "$proof")"
expected_ref="$image_name:$staging_tag"
if [[ "$proof_run" != "$run_id" || "$proof_attempt" != "$attempt" ||
      "$proof_ref" != "$expected_ref" || "$staging_tag" != "staging-$run_id-$attempt" ]]; then
  echo "Candidate proof identifiers do not match the requested release candidate." >&2
  exit 1
fi

git fetch --force origin "refs/heads/$default_branch:refs/remotes/origin/$default_branch"
git fetch --force origin "$commit"
if ! git merge-base --is-ancestor "$commit" "origin/$default_branch"; then
  echo "Candidate commit is not contained in the default branch history." >&2
  exit 1
fi

manifest_output="$(docker buildx imagetools inspect "$expected_ref" | tee /dev/stderr)"
inspected_digest="$(awk '/^Digest:/ { print $2; exit }' <<< "$manifest_output")"
if [[ "$inspected_digest" != "$digest" ]]; then
  echo "Staging manifest resolves to '$inspected_digest', expected '$digest'." >&2
  exit 1
fi

git fetch --force --tags origin
tag_ref="refs/tags/$version"
if git show-ref --verify --quiet "$tag_ref"; then
  tag_commit="$(git rev-parse "$tag_ref^{commit}")"
  if [[ "$tag_commit" != "$commit" ]]; then
    echo "Git tag '$version' already exists on a different commit." >&2
    exit 1
  fi
fi

set +e
version_inspect="$(docker buildx imagetools inspect "$image_name:$version" 2>&1)"
version_status=$?
set -e
if [[ $version_status -eq 0 ]]; then
  version_digest="$(printf '%s\n' "$version_inspect" | awk '/^Digest:/ { print $2; exit }')"
  if [[ "$version_digest" != "$digest" ]]; then
    echo "Existing '$version' image tag resolves to '$version_digest', expected '$digest'." >&2
    exit 1
  fi
fi

set +e
latest_inspect="$(docker buildx imagetools inspect "$image_name:latest" 2>&1)"
latest_status=$?
set -e
if [[ $latest_status -eq 0 ]]; then
  latest_digest="$(printf '%s\n' "$latest_inspect" | awk '/^Digest:/ { print $2; exit }')"
  if [[ "$latest_digest" != "$digest" ]]; then
    docker pull --quiet --platform linux/amd64 "$image_name:latest" >/dev/null
    latest_image="$(docker image inspect "$image_name:latest" --format '{{.Id}}')"
    latest_version="$(docker image inspect "$image_name:latest" --format '{{ index .Config.Labels "org.opencontainers.image.version" }}')"
    if [[ -z "$latest_version" || ! "$latest_version" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
      echo "Existing 'latest' image has no valid final release version." >&2
      exit 1
    fi
    if [[ "$(printf '%s\n%s\n' "$latest_version" "$version" | sort -V | tail -n 1)" == "$latest_version" ]]; then
      echo "Candidate '$version' would not advance beyond existing 'latest' '$latest_version'." >&2
      exit 1
    fi
  fi
else
  latest_version=""
fi

if ! git show-ref --verify --quiet "$tag_ref"; then
  git config user.name "github-actions[bot]"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  git tag -a "$version" "$commit" -m "Release $version"
  if ! git push origin "refs/tags/$version"; then
    git fetch --force --tags origin
    if ! git show-ref --verify --quiet "$tag_ref"; then
      echo "Git tag '$version' could not be created." >&2
      exit 1
    fi
    tag_commit="$(git rev-parse "$tag_ref^{commit}")"
    if [[ "$tag_commit" != "$commit" ]]; then
      echo "Git tag '$version' raced with a tag on a different commit." >&2
      exit 1
    fi
  fi
fi

docker buildx imagetools create \
  --tag "$image_name:$version" \
  --tag "$image_name:latest" \
  "$image_name@$digest"

promoted_version_output="$(docker buildx imagetools inspect "$image_name:$version" | tee /dev/stderr)"
promoted_version_digest="$(awk '/^Digest:/ { print $2; exit }' <<< "$promoted_version_output")"
promoted_latest_output="$(docker buildx imagetools inspect "$image_name:latest" | tee /dev/stderr)"
promoted_latest_digest="$(awk '/^Digest:/ { print $2; exit }' <<< "$promoted_latest_output")"
if [[ "$promoted_version_digest" != "$digest" || "$promoted_latest_digest" != "$digest" ]]; then
  echo "Promoted image tags do not resolve to candidate digest '$digest'." >&2
  exit 1
fi

container_name="fsplit-release-assets-${GITHUB_RUN_ID:-manual}"
docker create --platform linux/amd64 --name "$container_name" "$image_name@$digest" >/dev/null
trap 'docker rm -f "$container_name" >/dev/null 2>&1 || true; rm -rf "$proof_dir" "$asset_dir"' EXIT

mkdir -p "$asset_dir"
docker cp "$container_name:/usr/share/licenses/fsplit/LICENSE" "$asset_dir/LICENSE"
docker cp "$container_name:/usr/share/licenses/fsplit/THIRD_PARTY_NOTICES_GO.txt" "$asset_dir/THIRD_PARTY_NOTICES_GO.txt"
docker cp "$container_name:/usr/share/licenses/fsplit/THIRD_PARTY_NOTICES_WEB.txt" "$asset_dir/THIRD_PARTY_NOTICES_WEB.txt"
docker rm -f "$container_name" >/dev/null

(
  cd "$asset_dir"
  sha256sum LICENSE THIRD_PARTY_NOTICES_GO.txt THIRD_PARTY_NOTICES_WEB.txt > SHA256SUMS
)

set +e
release_json="$(gh api "repos/$repo/releases/tags/$version" 2>/dev/null)"
release_status=$?
set -e

if [[ $release_status -ne 0 ]]; then
  gh release create "$version" \
    --repo "$repo" \
    --title "$version" \
    --target "$commit" \
    --generate-notes \
    --verify-tag \
    "$asset_dir/LICENSE" \
    "$asset_dir/THIRD_PARTY_NOTICES_GO.txt" \
    "$asset_dir/THIRD_PARTY_NOTICES_WEB.txt" \
    "$asset_dir/SHA256SUMS"
else
  release_target="$(printf '%s' "$release_json" | jq -r '.target_commitish')"
  if [[ "$release_target" != "$commit" ]]; then
    echo "Existing GitHub release '$version' targets '$release_target', expected '$commit'." >&2
    exit 1
  fi

  for asset_name in LICENSE THIRD_PARTY_NOTICES_GO.txt THIRD_PARTY_NOTICES_WEB.txt SHA256SUMS; do
    existing_asset_id="$(printf '%s' "$release_json" | jq -r --arg name "$asset_name" '.assets[]? | select(.name == $name) | .id' | head -n 1)"
    if [[ -n "$existing_asset_id" ]]; then
      gh api "repos/$repo/releases/assets/$existing_asset_id" \
        -H "Accept: application/octet-stream" > "$asset_dir/existing-$asset_name"
      if ! cmp -s "$asset_dir/existing-$asset_name" "$asset_dir/$asset_name"; then
        echo "Existing release asset '$asset_name' differs from the candidate image." >&2
        exit 1
      fi
    else
      gh release upload "$version" --repo "$repo" --clobber "$asset_dir/$asset_name"
    fi
  done
fi

{
  echo "## Release $version"
  echo ""
  echo "- Commit: \`$commit\`"
  echo "- Image: \`$image_name@$digest\`"
  echo "- Image tags: \`$version\`, \`latest\`"
  echo "- Candidate: \`$run_id / attempt $attempt\`"
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

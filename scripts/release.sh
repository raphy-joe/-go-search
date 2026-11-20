#!/usr/bin/env bash
set -Eeuo pipefail
# Deliberately separate from the existing flat deployment; see docs/operations.md.
: "${RELEASE_ROOT:?Set a dedicated release directory outside the existing checkout}"
: "${SOURCE_REPO:?Set the local Git checkout containing the tested commit}"
: "${DATA_DIR:?Set the existing shared data directory}"
: "${PORT:=3000}"
export DATA_DIR PORT
root=$(realpath "$RELEASE_ROOT")
repo=$(realpath "$SOURCE_REPO")
data=$(realpath "$DATA_DIR")
[[ "$root" != / && "$root" != "$repo" && "$root" != "$data" ]] || { echo 'Unsafe release root' >&2; exit 1; }
mkdir -p "$root/releases" "$root/backups"
current="$root/current"
old=$(readlink -f "$current" || true)
mode=${1:-}
target=''
if [[ "$mode" == deploy ]]; then
  commit=$(git -C "$repo" rev-parse --verify "${2:?Commit required}^{commit}")
  target="$root/releases/$commit"
  [[ ! -e "$target" ]] || { echo 'Release already exists; use rollback to activate it' >&2; exit 1; }
  mkdir "$target"
  git -C "$repo" archive "$commit" | tar -x -C "$target"
  (
    cd "$target"
    npm ci --no-audit --no-fund || { echo 'Native module install failed; build using the installed runtime/toolchain' >&2; npm_config_build_from_source=true npm ci --no-audit --no-fund; }
    BACKGROUND_TASKS_DISABLED=1 npm test
    npm run test:smoke -- --local
  )
elif [[ "$mode" == rollback ]]; then
  [[ "${2:-}" =~ ^[0-9a-f]{40}$ ]] || { echo 'A full release SHA is required' >&2; exit 1; }
  target="$root/releases/$2"
  [[ -f "$target/package-lock.json" && -d "$target/node_modules" ]] || exit 1
else
  echo 'Usage: bash scripts/release.sh deploy COMMIT | rollback FULL_SHA' >&2; exit 1
fi
[[ "$data" != "$target" && "$data" != "$target/"* ]] || { echo 'Data must be outside the release directory' >&2; exit 1; }
if [[ -f "$data/yunbisai.db" ]]; then
  node "$target/scripts/backup.js" backup "$data/yunbisai.db" "$root/backups/$(date -u +%Y%m%dT%H%M%S)-${mode}"
fi
activate() {
  local release=$1
  ln -s "$release" "$root/.current-$$"
  mv -Tf "$root/.current-$$" "$current"
  GO_SEARCH_CURRENT="$current" APP_RELEASE="$(basename "$release")" pm2 startOrReload "$current/ecosystem.config.cjs" --update-env
}
recover() {
  local code=$?
  trap - ERR
  if [[ -n "$old" && -f "$old/ecosystem.config.cjs" ]]; then activate "$old" || true; fi
  echo 'Activation failed; restored previous code when available. Database was NOT rolled back.' >&2
  exit "$code"
}
trap recover ERR
activate "$target"
ready=0
for attempt in {1..40}; do
  if node -e 'fetch(process.argv[1],{signal:AbortSignal.timeout(1500)}).then(async r=>{const data=await r.json();if(!r.ok || data.status!=="ok" || data.release!==process.argv[2])process.exit(1)}).catch(()=>process.exit(1))' "http://127.0.0.1:$PORT/healthz" "$(basename "$target")"; then ready=1; break; fi
  sleep 1
done
[[ "$ready" == 1 ]]
node "$target/scripts/smoke.js" "http://127.0.0.1:$PORT"
trap - ERR
echo "Active release: $target"

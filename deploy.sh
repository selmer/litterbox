#!/bin/bash
set -euo pipefail

COMMAND="${1:-deploy}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAS_USER="${NAS_USER:-selmer}"
NAS_HOST="${NAS_HOST:-192.168.68.115}"
NAS_PATH="${NAS_PATH:-/volume1/docker/litterbox}"
ALLOW_DIRTY_DEPLOY="${ALLOW_DIRTY_DEPLOY:-false}"
NPM_GLOBALCONFIG="$SCRIPT_DIR/frontend/.npm-globalconfig"
VENV_DIR="$SCRIPT_DIR/.venv"
PYTHON="$VENV_DIR/bin/python"

ensure_backend_venv() {
  if [[ ! -x "$PYTHON" ]] || [[ "$("$PYTHON" --version 2>/dev/null)" != "Python 3.13."* ]]; then
    echo "Creating backend virtual environment with Python 3.13..."
    if command -v uv >/dev/null 2>&1; then
      uv python install 3.13 --no-bin
      uv venv --python 3.13 --managed-python --seed --clear "$VENV_DIR"
    elif command -v python3.13 >/dev/null 2>&1; then
      python3.13 -m venv --clear "$VENV_DIR"
    else
      echo "Python 3.13 or uv is required for backend validation." >&2
      return 1
    fi
  fi

  if ! "$PYTHON" -m pip --version >/dev/null 2>&1; then
    echo "Bootstrapping pip in backend virtual environment..."
    "$PYTHON" -m ensurepip --upgrade
  fi
}

validate() {
  ensure_backend_venv

  echo "Installing backend dependencies..."
  "$PYTHON" -m pip install --cache-dir "$VENV_DIR/pip-cache" -r requirements.txt -q

  echo "Running backend tests..."
  "$PYTHON" -m pytest tests/ -v

  echo "Installing frontend dependencies..."
  (cd frontend && NPM_CONFIG_GLOBALCONFIG="$NPM_GLOBALCONFIG" npm ci)

  echo "Running frontend lint..."
  (cd frontend && NPM_CONFIG_GLOBALCONFIG="$NPM_GLOBALCONFIG" npm run lint)

  echo "Running frontend tests..."
  (cd frontend && NPM_CONFIG_GLOBALCONFIG="$NPM_GLOBALCONFIG" npm test)

  echo "Building frontend..."
  (cd frontend && NPM_CONFIG_GLOBALCONFIG="$NPM_GLOBALCONFIG" npm run build)
}

# Pass exact arguments to the remote POSIX shell without interpreting the path.
remote_quote() {
  printf "'%s'" "${1//\'/\'\\\'\'}"
}

verify_remote_target() {
  # The remote checkout may still use the old Compose definition. Verify the
  # candidate definition and its guard before pushing or changing that checkout.
  local script
  script=$(cat <<'EOF'
set -euo pipefail
cd "$1"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
tar -xf - -C "$scratch"
printf 'services:\n  db:\n    build:\n      context: "%s"\n' "$scratch" > "$scratch/preflight.yml"
sudo docker compose --project-directory "$PWD" -f "$scratch/docker-compose.yml" -f "$scratch/preflight.yml" build db
sudo docker compose --project-directory "$PWD" -f "$scratch/docker-compose.yml" -f "$scratch/preflight.yml" run --rm --no-deps -T db check-ready
EOF
  )
  tar -C "$SCRIPT_DIR" -cf - docker-compose.yml Dockerfile.postgres19 scripts/postgres19-entrypoint.sh |
    ssh "$NAS_USER@$NAS_HOST" "bash -c $(remote_quote "$script") -- $(remote_quote "$NAS_PATH")"
}

case "$COMMAND" in
  validate)
    validate
    echo "Validation complete"
    ;;
  deploy)
    if [[ "$(git branch --show-current)" != "master" ]]; then
      echo "Refusing production deployment outside master. Complete and approve the feature merge first." >&2
      exit 1
    fi
    echo "Litterbox deploy starting..."
    git pull --ff-only

    if [[ -n "$(git status --porcelain)" && "$ALLOW_DIRTY_DEPLOY" != "true" ]]; then
      echo "Refusing to deploy with local changes. Commit them first, or set ALLOW_DIRTY_DEPLOY=true."
      exit 1
    fi

    validate

    echo "Verifying the PostgreSQL 19 target on NAS..."
    if ! verify_remote_target; then
      echo "PostgreSQL 19 preflight failed. Follow docs/POSTGRESQL_UPGRADE.md before deploying." >&2
      exit 1
    fi

    echo "Pushing current branch..."
    git push

    echo "Deploying to NAS..."
    ssh "$NAS_USER@$NAS_HOST" "
      cd $(remote_quote "$NAS_PATH") &&
      test \"\$(git branch --show-current)\" = master &&
      git pull --ff-only &&
      sudo docker compose build db &&
      sudo docker compose run --rm --no-deps -T db check-ready &&
      sudo docker compose up --build -d
    "

    echo "Deploy complete: http://$NAS_HOST:8001"
    ;;
  *)
    echo "Usage: $0 [validate|deploy]"
    exit 2
    ;;
esac

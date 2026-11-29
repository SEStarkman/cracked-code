#!/usr/bin/env bash
set -euo pipefail
APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
: "${STARKLABS_CI_ROOT:?Set STARKLABS_CI_ROOT to the shared CI checkout}"
exec uv run "$STARKLABS_CI_ROOT/concourse/pipeline.py" install \
  --app crackedcode --pipeline crackedcode --config "$APP_ROOT/ci/pipeline.yml" "$@"

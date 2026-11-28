#!/usr/bin/env bash
set -euo pipefail
APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec fly "$@" set-pipeline --pipeline crackedcode --config "$APP_ROOT/ci/pipeline.yml"

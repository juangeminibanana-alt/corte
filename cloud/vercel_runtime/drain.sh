#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PYTHONDONTWRITEBYTECODE=1
exec ./.venv/bin/python -m cloud.vercel_runtime.drain

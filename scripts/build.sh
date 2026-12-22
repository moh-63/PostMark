#!/usr/bin/env bash
# Build the Lambda packages into build/<function>/ for Terraform to zip.
#
# Why this script exists: Lambda runs Linux on arm64 (Graviton), but we develop
# on macOS. Libraries like Pillow and numpy contain compiled code, so a plain
# `pip install` on a Mac would fetch macOS binaries that crash in Lambda.
# The --platform / --only-binary flags make pip download the Linux arm64
# wheels instead, without needing Docker.
#
# Usage: scripts/build.sh            # build every function
#        scripts/build.sh worker     # build just one
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON_VERSION="3.14"
# Lambda's python3.14 runtime is Amazon Linux 2023 (glibc 2.34), so it can run
# wheels built for glibc 2.28 or older. Newer libraries (Pillow 13) only ship
# the manylinux_2_28 tag, older ones only manylinux2014 (= 2.17): accept both.
PLATFORMS=(--platform manylinux_2_28_aarch64 --platform manylinux2014_aarch64)

build() {
  local fn="$1"           # function name = source folder (api, worker)
  local out="$ROOT/build/$fn"

  echo "==> building $fn"
  rm -rf "$out"
  mkdir -p "$out"

  # 1. Third-party libraries, as Linux arm64 wheels.
  python3 -m pip install \
    --quiet \
    --requirement "$ROOT/$fn/requirements.txt" \
    --target "$out" \
    "${PLATFORMS[@]}" \
    --implementation cp \
    --python-version "$PYTHON_VERSION" \
    --only-binary=:all: \
    --upgrade

  # 2. Our own code, kept as a package so imports look the same as in tests
  #    (`from worker.exif import ...`).
  rsync -a --prune-empty-dirs --exclude='__pycache__/' --include='*/' \
    --include='*.py' --include='*.json.gz' --exclude='*' "$ROOT/$fn/" "$out/$fn/"

  # 3. Remove files Lambda never needs, to stay under the 250 MB unzipped limit.
  find "$out" -type d \( -name '__pycache__' -o -name 'tests' \) -prune -exec rm -rf {} +
  find "$out" -name '*.pyi' -delete

  echo "    $(du -sh "$out" | cut -f1) unzipped"
}

if [[ $# -gt 0 ]]; then
  for fn in "$@"; do build "$fn"; done
else
  build api
  build worker
fi

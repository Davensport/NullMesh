#!/usr/bin/env bash
set -euo pipefail

# NullMesh Arch Linux / CachyOS Auto-Updater & Zero-Trace Launcher
# Pulls latest commits if inside a git repo, rebuilds only when needed,
# and launches NullMesh in /dev/shm RAM-only mode.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

NEED_BUILD=0
if [[ ! -f "${ROOT_DIR}/apps/desktop/dist-electron/main.cjs" || ! -f "${ROOT_DIR}/apps/desktop/dist/index.html" ]]; then
  NEED_BUILD=1
fi

if [[ -d "${ROOT_DIR}/.git" ]] && command -v git >/dev/null 2>&1; then
  BEFORE_SHA="$(git rev-parse HEAD 2>/dev/null || true)"
  if git pull --ff-only >/dev/null 2>&1; then
    AFTER_SHA="$(git rev-parse HEAD 2>/dev/null || true)"
    if [[ -n "${BEFORE_SHA}" && "${BEFORE_SHA}" != "${AFTER_SHA}" ]]; then
      NEED_BUILD=1
    fi
  fi
fi

if [[ ! -d "${ROOT_DIR}/node_modules" ]]; then
  npm install
  NEED_BUILD=1
fi

if [[ "${NEED_BUILD}" -eq 1 ]]; then
  npm run build
fi

exec "${SCRIPT_DIR}/launch-linux-zerotrace.sh" "$@"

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
  git checkout -- package-lock.json 2>/dev/null || true
  echo "[NullMesh] Checking for updates from GitHub..."
  if git pull --ff-only; then
    AFTER_SHA="$(git rev-parse HEAD 2>/dev/null || true)"
    if [[ -n "${BEFORE_SHA}" && "${BEFORE_SHA}" != "${AFTER_SHA}" ]]; then
      echo "[NullMesh] Updated ${BEFORE_SHA:0:7} -> ${AFTER_SHA:0:7}, rebuilding..."
      NEED_BUILD=1
    fi
  else
    echo "[NullMesh] Warning: git pull failed; launching current build."
  fi
fi

if [[ ! -d "${ROOT_DIR}/node_modules" ]]; then
  npm install
  NEED_BUILD=1
fi

if [[ ! -f "${ROOT_DIR}/node_modules/electron/path.txt" || ! -f "${ROOT_DIR}/node_modules/electron/dist/electron" ]]; then
  echo "[NullMesh] Downloading Electron runtime binary..."
  node "${ROOT_DIR}/scripts/ensure-electron-binary.mjs"
fi

if [[ "${NEED_BUILD}" -eq 1 ]]; then
  npm run build
fi

exec "${SCRIPT_DIR}/launch-linux-zerotrace.sh" "$@"

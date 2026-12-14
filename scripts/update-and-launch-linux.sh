#!/usr/bin/env bash
set -euo pipefail

# NullMesh Arch Linux / CachyOS Auto-Updater & Zero-Trace Launcher
# Pulls latest commits if inside a git repo, rebuilds only when needed,
# and launches NullMesh in /dev/shm RAM-only mode.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

if [[ "${NULLMESH_AUTO_RELAUNCH:-}" == "1" ]]; then
  if [[ -n "${NULLMESH_PARENT_PID:-}" ]]; then
    for _ in {1..16}; do
      if ! kill -0 "${NULLMESH_PARENT_PID}" 2>/dev/null; then
        break
      fi
      sleep 0.5
    done
  else
    sleep 1
  fi
fi

NEED_BUILD=0
NEED_INSTALL=0
if [[ ! -f "${ROOT_DIR}/apps/desktop/dist-electron/main.cjs" || ! -f "${ROOT_DIR}/apps/desktop/dist/index.html" ]]; then
  NEED_BUILD=1
fi

BEFORE_SHA=""
AFTER_SHA=""

if [[ -d "${ROOT_DIR}/.git" ]] && command -v git >/dev/null 2>&1; then
  BEFORE_SHA="$(git rev-parse HEAD 2>/dev/null || true)"
  git checkout -- package-lock.json 2>/dev/null || true
  echo "[NullMesh] Checking for updates from GitHub..."
  if git pull --ff-only || git pull --ff-only origin main; then
    AFTER_SHA="$(git rev-parse HEAD 2>/dev/null || true)"
    if [[ -n "${BEFORE_SHA}" && "${BEFORE_SHA}" != "${AFTER_SHA}" ]]; then
      echo "[NullMesh] Updated ${BEFORE_SHA:0:7} -> ${AFTER_SHA:0:7}, rebuilding..."
      NEED_BUILD=1
      if ! node "${ROOT_DIR}/scripts/check-update-state.mjs" --deps-changed "${BEFORE_SHA}" "${AFTER_SHA}"; then
        NEED_INSTALL=1
      fi
    fi
  else
    echo "[NullMesh] Warning: git pull failed; checking local repo status:"
    git status --short || true
  fi
fi

if ! node "${ROOT_DIR}/scripts/check-update-state.mjs" --check-built; then
  if [[ "${NEED_BUILD}" -eq 0 ]]; then
    echo "[NullMesh] Built version mismatch; forcing rebuild..."
  fi
  NEED_BUILD=1
fi

if [[ ! -d "${ROOT_DIR}/node_modules" || ! -d "${ROOT_DIR}/node_modules/tesseract.js" || ! -d "${ROOT_DIR}/node_modules/werift" ]]; then
  NEED_INSTALL=1
fi

if [[ "${NEED_INSTALL}" -eq 1 ]]; then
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

ICON_FILE="${ROOT_DIR}/apps/desktop/assets/icon.png"
if [[ -f "${ICON_FILE}" ]]; then
  for DESKTOP_FILE in "${HOME}/.local/share/applications/nullmesh.desktop" "${HOME}/Desktop/NullMesh.desktop"; do
    if [[ -f "${DESKTOP_FILE}" ]] && grep -q '^Icon=network-workgroup$' "${DESKTOP_FILE}"; then
      sed -i "s|^Icon=network-workgroup$|Icon=${ICON_FILE}|" "${DESKTOP_FILE}" || true
    fi
  done
fi

exec "${SCRIPT_DIR}/launch-linux-zerotrace.sh" "$@"

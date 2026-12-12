#!/usr/bin/env bash
set -euo pipefail

# NullMesh Arch Linux / CachyOS Zero-Trace Launcher
# Mounts Chromium's internal runtime state strictly inside /dev/shm (RAM tmpfs)
# and scrubs/unlinks the ephemeral directory on normal exit or signal.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_DIR="${ROOT_DIR}/apps/desktop"

RAM_SESSION_DIR="$(mktemp -d /dev/shm/nullmesh-session-XXXXXX)"
chmod 700 "${RAM_SESSION_DIR}"

cleanup() {
  if [[ -d "${RAM_SESSION_DIR}" ]]; then
    find "${RAM_SESSION_DIR}" -type f -exec shred -u -n 1 -z {} + 2>/dev/null || true
    rm -rf "${RAM_SESSION_DIR}"
  fi
}
trap cleanup EXIT INT TERM

export NULLMESH_RAM_DIR="${RAM_SESSION_DIR}"

EXTRA_FLAGS=(
  "--disk-cache-size=0"
  "--media-cache-size=0"
  "--disable-gpu-shader-disk-cache"
  "--disable-breakpad"
  "--disable-crash-reporter"
  "--ignore-gpu-blocklist"
)

if [[ "${XDG_SESSION_TYPE:-}" == "wayland" || -n "${WAYLAND_DISPLAY:-}" ]]; then
  EXTRA_FLAGS+=(
    "--ozone-platform-hint=auto"
    "--enable-features=WebRTCPipeWireCapturer,UseOzonePlatform,VaapiVideoEncoder,VaapiVideoDecoder,PlatformHEVCDecoderSupport"
  )
else
  EXTRA_FLAGS+=(
    "--enable-features=VaapiVideoEncoder,VaapiVideoDecoder,PlatformHEVCDecoderSupport"
  )
fi

cd "${APP_DIR}"

if [[ -z "${ELECTRON_OVERRIDE_DIST_PATH:-}" && ! -f "${ROOT_DIR}/node_modules/electron/path.txt" && -x "/usr/bin/electron" ]]; then
  export ELECTRON_OVERRIDE_DIST_PATH="/usr/bin"
fi

if [[ -x "/usr/bin/electron" && "${ELECTRON_OVERRIDE_DIST_PATH:-}" == "/usr/bin" ]]; then
  /usr/bin/electron "${APP_DIR}/dist-electron/main.cjs" "${EXTRA_FLAGS[@]}" "$@"
else
  npx electron "${APP_DIR}/dist-electron/main.cjs" "${EXTRA_FLAGS[@]}" "$@"
fi

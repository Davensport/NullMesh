#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

chmod +x "${SCRIPT_DIR}"/*.sh

mkdir -p "${HOME}/.local/share/applications" "${HOME}/Desktop"

ENTRY="[Desktop Entry]
Name=NullMesh
Comment=Zero-Trace P2P E2EE Voice & Stage
Exec=/usr/bin/env bash \"${SCRIPT_DIR}/update-and-launch-linux.sh\"
Path=${ROOT_DIR}
Icon=${ROOT_DIR}/apps/desktop/assets/icon.png
Terminal=false
Type=Application
Categories=Network;Chat;
"

printf '%s' "${ENTRY}" > "${HOME}/.local/share/applications/nullmesh.desktop"
printf '%s' "${ENTRY}" > "${HOME}/Desktop/NullMesh.desktop"
chmod +x "${HOME}/.local/share/applications/nullmesh.desktop" "${HOME}/Desktop/NullMesh.desktop"

echo "Installed NullMesh shortcut to Desktop and App Menu (auto-updates via git pull on launch)."

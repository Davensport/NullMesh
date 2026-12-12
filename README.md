# NullMesh — Zero-Trace P2P E2EE Voice, Video & Stage (5–6 Peers)

NullMesh is a peer-to-peer, end-to-end encrypted, zero-trace Discord-style voice, video, screen-share, and text chat application engineered specifically for small groups of **5–6 concurrent peers** on **Windows 10/11** and **Arch Linux (CachyOS)** (both **Wayland + PipeWire** and **X11**).

---

## Architecture & Stack Rationale

NullMesh is structured as a modular TypeScript monorepo (`packages/core`, `packages/signaling`, `apps/desktop`):

| Layer | Responsibility | Implementation |
| --- | --- | --- |
| **Core Security & Media** (`@nullmesh/core`) | RAM buffer zeroization, bounded chat ring buffer, ECDH-P256 + HKDF-SHA256 + AES-256-GCM signaling/DataChannel E2EE, SFrame frame-level media encryption, 6-peer roster & glare state machine, 1–2 slot decentralized Lamport screen-share guard, AV1/HEVC/H.264/Opus 256 kbps SDP/codec negotiation, per-peer AIMD bandwidth controller | Pure TypeScript (`WebCrypto` + Web APIs, **zero** `fs` imports) |
| **Zero-Log Signaling** (`@nullmesh/signaling`) | Stateless WebSocket rendezvous keyed only by SHA-256 `roomToken`, enforces 6-peer room cap, relays AES-256-GCM encrypted SDP/ICE envelopes | Node.js `ws` strictly in RAM (**zero** disk writes, **zero** IP/payload logging) |
| **Desktop Shell & Media** (`apps/desktop`) | Electron + Chromium WebRTC engine, React UI, `RTCRtpScriptTransform` SFrame worker, WebAudio VAD/PTT & per-peer 0–200% gain pipeline, DXGI/WGC + WASAPI (Windows), PipeWire + `xdg-desktop-portal` (Arch/Wayland) | Electron + Vite + React |

### Why Electron + Chromium WebRTC over Tauri (WebView2 / WebKitGTK)?
- **Cross-OS PipeWire & WGC Parity:** Tauri on Linux relies on WebKitGTK, which lacks consistent `RTCRtpScriptTransform` support, hardware AV1 encoding, and unified `xdg-desktop-portal` PipeWire screen/window sharing. Electron embeds the exact same Chromium WebRTC stack across Windows and Arch/CachyOS.
- **Unrestricted Capture (Zero DRM):** Standard Electron omits Widevine CDM, explicitly sets `mainWindow.setContentProtection(false)`, enforces zero HDCP checks, and applies zero capture blackouts, resolution caps, or watermarks.
- **High-Bitrate AV1 & Opus 256 kbps:** Native Chromium AV1 hardware encoding (NVENC / AMF / VAAPI / QSV) with software fallback (`libaom` / `svt-av1`), HEVC/H.264 fallback, and Opus SDP tuning up to **256 kbps stereo** for studio/music streams.

---

## Zero-Trace Security & Threat Model

1. **RAM-Only Application State:**
   - Room secrets (`32` CSPRNG bytes) and ephemeral chat messages live in `ZeroizeBuffer` objects inside a bounded 250-slot `EphemeralChatStore`. Evicted slots, room leaves, and **Panic Wipe** (`Ctrl+Shift+Backspace` or red button) run a two-pass overwrite (CSPRNG + `0x00`) and drop all WebSockets/`RTCPeerConnection`s immediately.
   - Renderer `localStorage`, `sessionStorage`, and `indexedDB` are blocked in `electron/preload.ts`.
   - The only disk write possible in normal operation is the user explicitly clicking **One-Off Export** in the chat drawer, which opens a native Save dialog and discards the path immediately after writing once.
2. **End-to-End Encryption (E2EE):**
   - **Signaling Blindness:** Invite links (`nullmesh://join#<base64url>`) never leave the client; the signaling server only sees `SHA-256("nullmesh-rendezvous-v1:" || secret)` and relays AES-256-GCM encrypted SDP/ICE envelopes.
   - **DataChannel E2EE:** Each peer generates a fresh non-extractable `ECDH` (`P-256`) keypair per session and derives pairwise AES-256-GCM keys with a 64-message `ReplayGuard` sliding window.
   - **Media E2EE:** WebRTC DTLS-SRTP transport encryption **plus** frame-level `SFrameCryptoEngine` (AES-256-GCM via `RTCRtpScriptTransform`) with epoch rotation on peer join/leave.
3. **OS Runtime Temp Directory Handling (Honest Platform Boundaries):**
   - **Arch Linux / CachyOS:** `electron/main.ts` and `scripts/launch-linux-zerotrace.sh` place Chromium's internal `userData`/`sessionData`/`cache` inside `/dev/shm` (RAM-only `tmpfs`, `0700`) and scrub/delete it on exit.
   - **Windows 10/11:** Windows has no built-in `/dev/shm`. NullMesh uses `session.fromPartition('ephemeral-nullmesh', { cache: false })` with `--disk-cache-size=0`, `--disable-gpu-shader-disk-cache`, and `--disable-crash-reporter`, and synchronously scrubs & deletes its ephemeral runtime folder on exit. For strict RAM-only OS runtime handles on Windows, mount a RAM disk (e.g. ImDisk `R:\`) and set `NULLMESH_RAM_DIR=R:\` (or pass `-RamDiskRoot R:\` to `scripts/launch-windows-zerotrace.ps1`).

---

## 5–6 Peer Mesh Guardrails & Media Controls

- **Hard 6-Peer Room Cap:** Enforced both in `RoomController` and the signaling server (`room-full` on 7th peer), capping direct outbound streams per broadcaster at 5.
- **1–2 Concurrent Screen-Share Slot Guard:** Decentralized Lamport-clock slot lock (`ScreenShareSlotGuard`) limits active stage screen shares to `1` or `2` (default `2`) so home upload bandwidth isn't saturated.
- **Per-Viewer Step-Down (No Broadcaster Downgrade):** Any viewer can select `1080p60`, `720p30`, or `480p30` on an individual remote stream; `MeshBandwidthController` adjusts only that viewer's `RTCRtpSender.setParameters()` (`scaleResolutionDownBy`, `maxFramerate`, `maxBitrate`) while leaving other peers at full `1440p60` / `4K60`.

---

## Setup & Build Instructions

### Prerequisites (Both OSes)
- **Node.js 22+** (`node -v` >= 22.0.0) & **npm 10+**

### 1. Arch Linux / CachyOS Setup

Install PipeWire, desktop portals (pick the portal matching your compositor/DE), FFmpeg/SVT-AV1, and GPU VAAPI/NVENC drivers:

```bash
# Core audio, PipeWire screen-sharing & portal
sudo pacman -S --needed nodejs npm pipewire pipewire-pulse wireplumber xdg-desktop-portal ffmpeg svt-av1

# Install the portal matching your Wayland compositor / DE:
#   Hyprland: sudo pacman -S xdg-desktop-portal-hyprland
#   KDE Plasma: sudo pacman -S xdg-desktop-portal-kde
#   GNOME/Sway/Other: sudo pacman -S xdg-desktop-portal-gtk xdg-desktop-portal-wlr

# GPU Hardware AV1 / HEVC / H.264 Drivers (install for your GPU):
#   NVIDIA (RTX 40/50 series for AV1 NVENC): sudo pacman -S nvidia-utils libva-nvidia-driver
#   AMD (RX 7000+ for AV1 VAAPI):           sudo pacman -S mesa libva-mesa-driver vulkan-radeon
#   Intel (Arc / Meteor Lake+ AV1 QSV/VAAPI): sudo pacman -S intel-media-driver libva-utils
```

Build and launch in `/dev/shm` zero-trace mode:

```bash
cd nullmesh
npm install
npm run typecheck
npm run build
chmod +x scripts/launch-linux-zerotrace.sh
./scripts/launch-linux-zerotrace.sh
```

### 2. Windows 10/11 Setup

- Ensure **Node.js 22+** is installed.
- GPU drivers for hardware AV1 encoding:
  - **NVIDIA RTX 40/50 Series:** GeForce Game Ready / Studio Driver 531+ (MediaFoundation + NVENC AV1).
  - **AMD Radeon RX 7000+:** Adrenalin 23.x+ (AMF AV1).
  - **Intel Arc / Core Ultra:** Intel Graphics Driver 31.x+ (QSV AV1).
  - Older GPUs automatically fall back to software AV1 (`libaom` / `svt-av1`) or H.264/VP9.
- Capture uses native **DXGI / Windows Graphics Capture (WGC)** and **WASAPI** loopback audio out of the box (no extra packages needed).

In PowerShell (note `npm.cmd` and `.cmd` launcher if script execution policy restricts `.ps1` scripts):

```powershell
cd nullmesh
npm.cmd install
npm.cmd run typecheck
npm.cmd run build
.\scripts\launch-windows-zerotrace.cmd
# Or bypass PowerShell execution policy for the .ps1 launcher:
# powershell -ExecutionPolicy Bypass -File .\scripts\launch-windows-zerotrace.ps1
# Optional RAM disk backing on Windows:
# .\scripts\launch-windows-zerotrace.cmd "R:\"
```

---

## Running Signaling & Optional Zero-Log TURN

### Local / Self-Hosted Zero-Log Signaling Server
You can click **Host Local** inside the Electron app, or run the standalone RAM-only signaling server on any VPS/LAN host:

```bash
HOST=0.0.0.0 PORT=8443 npm run start:signaling
```

Place behind Caddy/Nginx with TLS (`wss://your-domain`) with access logs disabled (`log { output discard }` in Caddy, `access_log off;` in Nginx).

### Optional Zero-Log `coturn` (For Symmetric / Double-NAT Peers)
If any peer sits behind strict CGNAT/symmetric NAT, run `coturn` with logging completely disabled:

```bash
turnserver \
  --listening-port=3478 \
  --fingerprint \
  --lt-cred-mech \
  --user=nullmesh:ephemeral-pass \
  --realm=nullmesh.local \
  --no-stdout-log \
  --log-file=/dev/null \
  --syslog=0 \
  --no-cli
```

---

## Verification & Zero-Disk-Write Tests

```bash
npm run typecheck   # Type-checks core, signaling, desktop renderer, and Electron main/preload
npm run build       # Compiles core, signaling, Vite UI, and CJS Electron bundles
npm test            # Runs unit + 6-peer E2EE integration + fs write-hook zero-disk-write audit
```

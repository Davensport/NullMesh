# NullMesh Versioning & Auto-Commit Policy

**Current Version:** `0.1.64`

## Mandatory Workflow on Every Change

Whenever code changes are made to NullMesh (`D:\NullMesh`), the agent **MUST** automatically perform all of the following steps before finishing — **without waiting to be asked**:

1. **Bump the Version** (e.g. increment patch `0.1.XX` -> `0.1.(XX+1)`) across **all five locations**:
   - `package.json` (`"version"`)
   - `apps/desktop/package.json` (`"version"`)
   - `packages/core/package.json` (`"version"`)
   - `packages/signaling/package.json` (`"version"`)
   - `apps/desktop/src/webrtc/peerMesh.ts` (fallback `__NULLMESH_VERSION__` string literal)
   - Update `VERSION.md` (Current Version & Changelog) to match.

2. **Verify Typecheck, Build, and Tests** in `D:\NullMesh`:
   ```powershell
   npm.cmd run typecheck
   npm.cmd run build
   npm.cmd test
   ```

3. **Auto-Commit to Git**:
   - Stage all modified/new files (`git -C D:\NullMesh add -A`) and verify `git status --short` has no unintended scratch/temp artifacts.
   - Commit with a conventional commit message that includes the version, matching repo history:
     `feat: <summary> (v0.1.XX)` or `fix: <summary> (v0.1.XX)`.
   - Verify a clean working tree (`git status --short`) and confirm the new commit in `git log -n 2 --oneline`.
   - Do **not** push to `origin` unless the user explicitly asks.

### Locating `git.exe` on Windows

If `git` is not on `PATH` in the shell, locate it automatically from:
1. `git` on `PATH`
2. `$env:LOCALAPPDATA\GitHubDesktop\app-*\resources\app\git\cmd\git.exe` (use the newest `app-*` folder)
3. `C:\Program Files\Git\cmd\git.exe`

---

## Changelog

- **v0.1.64** — Added **Hybrid Supernode** (`supernodeSfu.ts`, `werift`, `peerMesh.ts`, `StageView.tsx`), a built-in, zero-trace, RAM-only E2EE screen-share SFU relay that reduces every broadcaster's video encoding and upload from N× down to 1× while keeping voice, camera, chat, file transfers, parlays, and signaling 100% Direct P2P (with viewer Hide gating, glare-free pub/sub negotiation, hardware codec preservation, automatic failover back to Direct P2P if the Supernode leaves, and zero disk writes).
- **v0.1.63** — Restored strict CRLF (`\r\n`) line endings on `scripts/update-and-launch-windows.cmd` and `scripts/launch-windows-zerotrace.cmd` (plus `.gitattributes` enforcement for `*.cmd`/`*.bat`/`*.sh`), replaced the `for /L` + `tasklist | findstr` wait loop with a single-line PowerShell `Wait-Process -Timeout 10` call so `findstr` can never hang on stdin, and launched the Windows auto-updater via `start "NullMesh Updater"` so all updater steps share one clean console window instead of spawning stray `ping`/`findstr` Windows Terminal tabs.
- **v0.1.62** — Added a faint, click-through top-left streamer name badge (`.stream-owner-badge`) on each stream tile in `StageView.tsx` so peers can see who is streaming at a glance without hovering (brightens subtly with controls and hides cleanly during idle fullscreen).
- **v0.1.61** — Switched Parlay Tracker live ESPN score polling to a single-host E2EE relay (`startParlayFeedHost` / `stopParlayFeedHost` / `requestParlayFeedRefresh`, `parlay-feed-state`, `parlay-feed-refresh-req`): zero peers contact ESPN by default; only the 1 peer who clicks **Host Live Scores** fetches ESPN boxscores, strips them via `filterLiveGamesForParlays` down to tracked players, and relays filtered stats to everyone else over E2EE DataChannels.
- **v0.1.60** — Pressing `Ctrl+5` (or clicking Debug Log export inside a room) now automatically shares the diagnostic `.txt` log straight into the room's E2EE P2P chat with zero disk writes (falling back to Downloads only when offline/disconnected); also added a **Save Copy** button for shared files on sender cards (`saveRamFileTransfer` support for outgoing files).
- **v0.1.59** — Added per-card collapse/expand toggles (plus `Collapse All` / `Expand All` when multiple slips are tracked) to tracked parlay cards in `ParlayTrackerPanel.tsx`, keeping the summary header, odds, wager/payout, and hit counter visible when collapsed.
- **v0.1.58** — Fixed Push-To-Mute on Linux Wayland (`wayland-pipewire`) by adding a 3-tier Linux key-hold backend (`linux-evdev` `/dev/input/event*` for full global non-blocking support including Mouse4/5 when `input` group access is available -> `linux-x11` for pure X11 -> `linux-wayland-x11` keeping both XWayland polling and renderer DOM `keydown`/`keyup` active instead of letting XWayland suppress native Wayland key events), with truthful Wayland status & `usermod -aG input` hint; also fixed the Windows/Linux in-app auto-updater (`check-update-state.mjs`, `.built-version` stamp, `NULLMESH_PARENT_PID` exit wait, and skipping redundant `npm install` on pure version bumps) so updates never launch a stale cached build.
- **v0.1.57** — Auto-hid stream overlay control bars by default across grid, spotlight, and fullscreen views so streams are unobstructed until hovered (auto-hiding after 2.5s idle or mouse leave, while staying open when hovering the bar, focusing the Quality dropdown, or drawing), and upgraded all Audio Settings hotkeys (Push-To-Talk, Toggle Mute, Toggle Deafen, Debug Log, and Push-To-Mute) to interactive press-to-record multi-key combo binding (`Ctrl+Shift+M`, `Shift+M`, etc.).
- **v0.1.56** — Added a global, non-blocking Push-To-Mute (hold-to-mute) keybind defaulting to `V` and rebindable in Audio Settings (supports single keys, combos, standalone modifiers, and Mouse4/Mouse5 side buttons; persisted opt-in via `ptmAccelerator`; passive OS polling via Windows `key-hold-monitor.exe` `GetAsyncKeyState`, Linux X11 `XQueryKeymap`, and renderer fallback without stealing the key from typing or in-game controls).
- **v0.1.55** — Upgraded DraftKings slip OCR & parser for tall scrolling multi-game SGPx parlays (e.g. 20-pick slips): width-based upscaling with overlapping vertical OCR strips and seam deduplication, stripping trailing leg odds (`1+ -760`) so 2-line legs stay paired, `l+`/`I+` threshold normalization, orphan counting-stat target recovery, header-only odds locking, multi-game matchup scoping, and cleaning leading icon tokens like `li Bo Nix`.
- **v0.1.54** — Fixed Parlay Tracker scoreboard refresh loop triggered by mic-meter snapshot re-renders by keying `activeSports` on a stable sorted string (`activeSportsKey`), adding an in-flight guard (`refreshInFlightRef`), resetting `nowMs` on fetch, and clearing the in-memory ESPN boxscore cache on shutdown/Panic Wipe.
- **v0.1.53** — Restored unconditional pre-SDP `RTCRtpScriptTransform` receiver decrypt attachment on transceiver #0 (`attachTransceiverReceiverDecrypt` after `addTrack`) so Electron 45 does not short-circuit incoming voice decryption, while retaining rollback `.transform` re-verification; also disabled Opus DTX (`dtx: false`) on `voice-clean` to eliminate DTX/SFrame resume dropouts and concealment spikes.
- **v0.1.52** — Fixed H.264 SFrame black screen by preserving the VCL slice-header prefix (`first_mb_in_slice`, `slice_type`, `pic_parameter_set_id`) ahead of SFrame ciphertext so Chromium's `H264SpsPpsTracker` accepts encrypted frames; fixed Electron 45 `RTCRtpScriptTransform` audio bypass/distortion after SDP offer-collision rollbacks (`verifyPeerSFrameTransforms` + post-SRD re-attachment); and added a zero-trace RAM-only DraftKings screenshot-paste (`Ctrl+V`) Live Squad Parlay Tracker powered by local offline `tesseract.js` OCR and public ESPN scoreboard/boxscore feeds.
- **v0.1.51** — Added automatic GPU hardware AV1 default codec selection (`detectHardwareAv1Support` / `detectDefaultVideoCodec` via `RTCRtpSender.getCapabilities` + `MediaCapabilities.encodingInfo({ type: 'webrtc', ... })`) so GPUs supporting hardware AV1 default to AV1 while others fall back to GPU H.264, without overriding explicitly saved user preferences.
- **v0.1.50** — Upgraded Electron to v45 (`D3D12VideoEncodeAccelerator`, `WebRtcAV1HWEncode`) to enable GPU hardware AV1 encoding on NVIDIA RTX 40-series GPUs, updated hardware encoder recognition for D3D12/VideoToolbox, and prioritized hardware-accelerated H.264 Main (`4d00`) / High (`6400`) profiles over Constrained Baseline (`42e0`).
- **v0.1.49** — Fixed H.264 SFrame black-screen bug by preserving unencrypted Annex-B SPS/PPS parameter sets ahead of the encrypted IDR payload and normalizing 3-byte vs 4-byte start codes across RTP packetization; also fixed `applyCodecPreferences` transceiver lookup before sender registration, added a `mediaStreamId` fallback in `shouldSendVideo`, and aggregated `remoteAudioLevel` by max across tracks.
- **v0.1.48** — Optimized voice/stream pipeline (Opus `usedtx=1` for clean voice mic, widened WASAPI loopback ring buffer to 60–160 ms, per-track SFrame replay scoping with 1024-frame window, pre-installed lookahead epochs to prevent join-time audio/video decrypt drops, smart resolution/AV1 bitrate scaling, and actual capture resolution in Telemetry HUD) and added Zero-Trace E2EE P2P File Transfer in chat (RAM-only mode up to 250 MB and Direct-to-Save streaming for multi-GB files with zero temp files).
- **v0.1.47** — Added simultaneous multi-stream support per peer (up to 3 concurrent screens/applications per peer within room slot limits), each with isolated per-stream WASAPI/PipeWire audio loopback, independent WebRTC video/audio transceivers, individual Stage tiles, Swap/Stop/+ Add Stream controls, and per-stream viewer volume/mute/hide/popout/quality controls.
- **v0.1.46** — Completely removed the Watch Party media bot, custom iframe scraper, and Watch Browser capture, restoring the codebase back to the `v0.1.42` feature baseline.
- **v0.1.45** — Watch Browser now uses the signed-in system Chrome/Edge profile by default (closing only its specific HWND on stop), added automatic Watch Browser fallback on `code 4` / FFmpeg decode errors using the original `sourcePageUrl`, deferred HTTP 200 stream headers until FFmpeg produces bytes, and added an optional isolated-profile toggle.
- **v0.1.44** — Added Watch Party custom iframe scraper (`!wscrape`), automatic Watch Browser Capture fallback (Chrome/Edge `--app` window + isolated window audio loopback, `!wbrowser`), fixed `did-fail-load` subframe abort in `iframeScraper.ts`, and added `VERSION.md` / auto-commit rules.
- **v0.1.43** — Watch Party media link streaming bot.

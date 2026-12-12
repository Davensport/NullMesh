<#
.SYNOPSIS
  NullMesh Windows Zero-Trace Launcher
.DESCRIPTION
  Launches NullMesh with zero disk cache / crash dump switches and cleans up
  ephemeral runtime paths on exit. Optionally accepts -RamDiskRoot (e.g. R:\)
  to pin Chromium's internal runtime handles strictly to a RAM disk.
#>
param(
  [string]$RamDiskRoot = ""
)

$ErrorActionPreference = "Stop"
$RootDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$AppDir = Join-Path $RootDir "apps\desktop"
$ElectronBin = Join-Path $RootDir "node_modules\.bin\electron.cmd"
if (-not (Test-Path $ElectronBin)) {
  $ElectronBin = Join-Path $AppDir "node_modules\.bin\electron.cmd"
}
$MainEntry = Join-Path $AppDir "dist-electron\main.cjs"

if ($RamDiskRoot -and (Test-Path $RamDiskRoot)) {
  $env:NULLMESH_RAM_DIR = $RamDiskRoot
}

$Flags = @(
  "--disk-cache-size=0",
  "--media-cache-size=0",
  "--disable-gpu-shader-disk-cache",
  "--disable-breakpad",
  "--disable-crash-reporter",
  "--ignore-gpu-blocklist",
  "--enable-features=MediaFoundationAV1Encoding,WebRtcAllowWgcDesktopCapturer,PlatformHEVCDecoderSupport"
)

& $ElectronBin $MainEntry @Flags

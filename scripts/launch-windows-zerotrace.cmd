@echo off
setlocal

for %%I in ("%~dp0..") do set "ROOT_DIR=%%~fI"
set "APP_DIR=%ROOT_DIR%\apps\desktop"
set "ELECTRON_BIN=%ROOT_DIR%\node_modules\.bin\electron.cmd"
if not exist "%ELECTRON_BIN%" set "ELECTRON_BIN=%APP_DIR%\node_modules\.bin\electron.cmd"
set "ELECTRON_EXE=%ROOT_DIR%\node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON_EXE%" set "ELECTRON_EXE=%APP_DIR%\node_modules\electron\dist\electron.exe"
set "MAIN_ENTRY=%APP_DIR%\dist-electron\main.cjs"

if not exist "%ELECTRON_EXE%" if not exist "%ELECTRON_BIN%" (
  echo [NullMesh] electron.cmd not found. Run "npm.cmd install" in "%ROOT_DIR%" first.
  exit /b 1
)

if not exist "%MAIN_ENTRY%" (
  echo [NullMesh] dist-electron\main.cjs not found. Run "npm.cmd run build" in "%ROOT_DIR%" first.
  exit /b 1
)

if not "%~1"=="" (
  if exist "%~1" set "NULLMESH_RAM_DIR=%~1"
)

if exist "%ELECTRON_EXE%" (
  start "" /D "%ROOT_DIR%" "%ELECTRON_EXE%" "%MAIN_ENTRY%" ^
    --disk-cache-size=0 ^
    --media-cache-size=0 ^
    --disable-gpu-shader-disk-cache ^
    --disable-breakpad ^
    --disable-crash-reporter ^
    --ignore-gpu-blocklist ^
    --enable-features=MediaFoundationAV1Encoding,WebRtcAllowWgcDesktopCapturer,PlatformHEVCEncoderSupport
  exit /b 0
)

call "%ELECTRON_BIN%" "%MAIN_ENTRY%" ^
  --disk-cache-size=0 ^
  --media-cache-size=0 ^
  --disable-gpu-shader-disk-cache ^
  --disable-breakpad ^
  --disable-crash-reporter ^
  --ignore-gpu-blocklist ^
  --enable-features=MediaFoundationAV1Encoding,WebRtcAllowWgcDesktopCapturer,PlatformHEVCEncoderSupport

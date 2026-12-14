@echo off
setlocal enabledelayedexpansion

set "SCRIPT_DIR=%~dp0"
for %%I in ("%~dp0..") do set "ROOT_DIR=%%~fI"

pushd "%ROOT_DIR%" || goto :fail_root

if "%NULLMESH_AUTO_RELAUNCH%"=="1" (
  echo [NullMesh] Waiting for previous instance to exit...
  if defined NULLMESH_PARENT_PID (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Wait-Process -Id %NULLMESH_PARENT_PID% -Timeout 10 -ErrorAction SilentlyContinue" >nul 2>&1
  ) else (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Sleep -Seconds 2" >nul 2>&1
  )
)

set "PATH=%ProgramFiles%\nodejs;%ProgramFiles%\Git\cmd;%LOCALAPPDATA%\Programs\Git\cmd;%PATH%"

where git >nul 2>&1
if errorlevel 1 (
  for /d %%D in ("%LOCALAPPDATA%\GitHubDesktop\app-*") do (
    if exist "%%~fD\resources\app\git\cmd\git.exe" (
      set "PATH=%%~fD\resources\app\git\cmd;!PATH!"
    )
  )
)

set "NEED_BUILD=0"
set "NEED_INSTALL=0"
if not exist "%ROOT_DIR%\apps\desktop\dist-electron\main.cjs" set "NEED_BUILD=1"
if not exist "%ROOT_DIR%\apps\desktop\dist\index.html" set "NEED_BUILD=1"
if not exist "%ROOT_DIR%\apps\desktop\dist-electron\wasapi-loopback.exe" set "NEED_BUILD=1"
if not exist "%ROOT_DIR%\apps\desktop\dist-electron\key-hold-monitor.exe" set "NEED_BUILD=1"

set "BEFORE_SHA="
set "AFTER_SHA="

if exist "%ROOT_DIR%\.git" (
  where git >nul 2>&1
  if not errorlevel 1 (
    for /f "delims=" %%H in ('git rev-parse HEAD 2^>nul') do set "BEFORE_SHA=%%H"
    git checkout -- package-lock.json >nul 2>&1
    echo [NullMesh] Checking for updates from GitHub...
    git pull --ff-only
    if errorlevel 1 (
      echo [NullMesh] Retrying update from origin/main...
      git pull --ff-only origin main
    )
    if not errorlevel 1 (
      for /f "delims=" %%H in ('git rev-parse HEAD 2^>nul') do set "AFTER_SHA=%%H"
      if defined BEFORE_SHA if not "!BEFORE_SHA!"=="!AFTER_SHA!" (
        echo [NullMesh] Updated !BEFORE_SHA:~0,7! -^> !AFTER_SHA:~0,7!, rebuilding...
        set "NEED_BUILD=1"
      )
    ) else (
      echo [NullMesh] Warning: git pull failed; checking local repo status:
      git status --short
    )
  )
)

where npm.cmd >nul 2>&1
if errorlevel 1 goto :fail_node

if defined BEFORE_SHA if defined AFTER_SHA if not "!BEFORE_SHA!"=="!AFTER_SHA!" (
  node "%ROOT_DIR%\scripts\check-update-state.mjs" --deps-changed "!BEFORE_SHA!" "!AFTER_SHA!"
  if errorlevel 1 set "NEED_INSTALL=1"
)

node "%ROOT_DIR%\scripts\check-update-state.mjs" --check-built
if errorlevel 1 (
  if "!NEED_BUILD!"=="0" (
    echo [NullMesh] Built version mismatch; forcing rebuild...
  )
  set "NEED_BUILD=1"
)

if not exist "%ROOT_DIR%\node_modules\electron\package.json" set "NEED_INSTALL=1"
if not exist "%ROOT_DIR%\node_modules\tesseract.js\package.json" set "NEED_INSTALL=1"
if not exist "%ROOT_DIR%\node_modules\werift\package.json" set "NEED_INSTALL=1"
if "!NEED_INSTALL!"=="1" (
  echo [NullMesh] Installing updated dependencies ^(takes ~30s^)...
  call npm.cmd install
  if errorlevel 1 goto :fail_install
  set "NEED_BUILD=1"
)

if not exist "%ROOT_DIR%\node_modules\electron\path.txt" goto :repair_electron
if not exist "%ROOT_DIR%\node_modules\electron\dist\electron.exe" goto :repair_electron
goto :electron_ok

:repair_electron
echo [NullMesh] Downloading Electron runtime binary...
node "%ROOT_DIR%\scripts\ensure-electron-binary.mjs"
if errorlevel 1 goto :fail_install

:electron_ok

if "!NEED_BUILD!"=="1" (
  echo [NullMesh] Building NullMesh...
  call npm.cmd run build
  if errorlevel 1 goto :fail_build
)

if exist "%ROOT_DIR%\apps\desktop\assets\icon.ico" (
  set "NM_ICON=%ROOT_DIR%\apps\desktop\assets\icon.ico"
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'NullMesh.lnk'; if (Test-Path $lnk) { $ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut($lnk); $want = $env:NM_ICON + ',0'; if ($s.IconLocation -ne $want) { $s.IconLocation = $want; $s.Save() } }" >nul 2>&1
)

echo [NullMesh] Launching in zero-trace RAM-only mode...
call "%SCRIPT_DIR%launch-windows-zerotrace.cmd" %*
if errorlevel 1 goto :fail_launch

popd
exit /b 0

:fail_root
echo [NullMesh] ERROR: Unable to enter directory "%ROOT_DIR%".
pause
exit /b 1

:fail_node
echo [NullMesh] ERROR: Node.js ^(npm.cmd^) was not found in PATH.
echo Please install Node.js LTS from https://nodejs.org and re-run.
popd >nul 2>&1
pause
exit /b 1

:fail_install
echo [NullMesh] ERROR: npm install failed. Check your internet connection and retry.
popd >nul 2>&1
pause
exit /b 1

:fail_build
echo [NullMesh] ERROR: Build failed.
popd >nul 2>&1
pause
exit /b 1

:fail_launch
echo [NullMesh] ERROR: Failed to launch Electron.
popd >nul 2>&1
pause
exit /b 1

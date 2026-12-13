@echo off
setlocal

set "REPO_URL=https://github.com/Davensport/NullMesh.git"
set "INSTALL_DIR=%USERPROFILE%\NullMesh"
set "PATH=%ProgramFiles%\nodejs;%ProgramFiles%\Git\cmd;%LOCALAPPDATA%\Programs\Git\cmd;%PATH%"

echo ==============================================
echo  NullMesh Windows 1-Click Installer ^& Updater
echo ==============================================
echo.

where git >nul 2>&1
if errorlevel 1 (
  echo [NullMesh] Git not found. Installing Git via winget...
  winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
  set "PATH=%ProgramFiles%\Git\cmd;%LOCALAPPDATA%\Programs\Git\cmd;%ProgramFiles(x86)%\Git\cmd;%PATH%"
  where git >nul 2>&1
  if errorlevel 1 (
    echo.
    echo [NullMesh] ERROR: Could not install Git automatically.
    echo Download Git from https://git-scm.com/download/win then double-click this file again.
    pause
    exit /b 1
  )
)

where node >nul 2>&1
if errorlevel 1 goto :install_node
where npm.cmd >nul 2>&1
if not errorlevel 1 goto :node_ready

:install_node
echo [NullMesh] Node.js LTS not found. Installing Node.js via winget...
winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
set "PATH=%ProgramFiles%\nodejs;%APPDATA%\npm;%PATH%"
where node >nul 2>&1
if errorlevel 1 goto :fail_node
where npm.cmd >nul 2>&1
if errorlevel 1 goto :fail_node

:node_ready
if not exist "%INSTALL_DIR%\.git" (
  if exist "%INSTALL_DIR%" (
    dir /b "%INSTALL_DIR%" 2>nul | findstr . >nul
    if not errorlevel 1 (
      echo.
      echo [NullMesh] ERROR: "%INSTALL_DIR%" already exists and is not a NullMesh git repo.
      echo Please rename or remove "%INSTALL_DIR%" and re-run this installer.
      pause
      exit /b 1
    )
  )
  echo [NullMesh] Cloning NullMesh into "%INSTALL_DIR%"...
  git clone "%REPO_URL%" "%INSTALL_DIR%"
  if errorlevel 1 (
    echo.
    echo [NullMesh] ERROR: Failed to clone %REPO_URL%.
    pause
    exit /b 1
  )
) else (
  echo [NullMesh] Existing install found at "%INSTALL_DIR%" — updating...
)

set "NM_TARGET=%INSTALL_DIR%\scripts\update-and-launch-windows.cmd"
set "NM_WORKDIR=%INSTALL_DIR%"
set "NM_ICON=%INSTALL_DIR%\apps\desktop\assets\icon.ico"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$desktop = [Environment]::GetFolderPath('Desktop'); $lnk = Join-Path $desktop 'NullMesh.lnk'; $ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut($lnk); $s.TargetPath = $env:NM_TARGET; $s.WorkingDirectory = $env:NM_WORKDIR; $s.Description = 'NullMesh Zero-Trace P2P (Auto-Updating)'; if (Test-Path $env:NM_ICON) { $s.IconLocation = ($env:NM_ICON + ',0') }; $s.Save(); Write-Host ('[NullMesh] Desktop shortcut ready: ' + $lnk)"
if errorlevel 1 (
  echo [NullMesh] Warning: Could not create Desktop shortcut ^(continuing launch^).
)

echo.
echo [NullMesh] Finishing setup and launching NullMesh...
call "%INSTALL_DIR%\scripts\update-and-launch-windows.cmd"
exit /b %ERRORLEVEL%

:fail_node
echo.
echo [NullMesh] ERROR: Could not install Node.js automatically.
echo Download Node.js LTS from https://nodejs.org then double-click this file again.
pause
exit /b 1

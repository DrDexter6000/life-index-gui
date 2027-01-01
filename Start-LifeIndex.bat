@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [Life Index] Node.js was not found in PATH. Please install Node.js 20+ first.
  pause
  exit /b 1
)

echo [Life Index] Starting GUI + Backend + Orbit AI+ ...
node "%~dp0scripts\start-all.mjs" %*
if errorlevel 1 (
  echo.
  echo [Life Index] Startup encountered an error. See details above.
  pause
  exit /b 1
)

echo.
echo Browser opened. You can close this window safely.
timeout /t 3 /nobreak >nul
endlocal

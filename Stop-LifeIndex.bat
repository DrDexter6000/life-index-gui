@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo [Life Index] Node.js was not found in PATH.
  pause
  exit /b 1
)

echo [Life Index] Stopping GUI + Backend + Orbit AI+ ...
node "%~dp0scripts\stop-all.mjs" %*
if errorlevel 1 (
  echo.
  echo [Life Index] Some ports may still be held by unrelated processes.
  pause
  exit /b 1
)

echo.
echo [Life Index] All project services stopped cleanly.
timeout /t 2 /nobreak >nul
endlocal

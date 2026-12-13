@echo off
rem Double-click to install the main-cx Herdr layout (see install.ps1 for details).
rem Runs install.ps1 next to this file; the log is install.log.
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set RC=%ERRORLEVEL%
echo.
if %RC% neq 0 (echo Install did not complete ^(exit code %RC%^). See install.log.) else (echo Finished. See install.log.)
pause
exit /b %RC%

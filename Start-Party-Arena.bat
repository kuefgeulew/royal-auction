@echo off
title Party Arena server - keep this window open
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
node server.js --open
echo.
echo The Party Arena server has stopped. Your game data is saved in the "data" folder.
echo Press any key to close this window.
pause >nul
exit /b 0

:nonode
echo.
echo  Node.js is not installed on this laptop.
echo.
echo  1. Your browser will open nodejs.org - download and install the LTS version.
echo     Accept the default options.
echo  2. Close this window, then double-click Start-Party-Arena.bat again.
echo.
start "" "https://nodejs.org/en/download"
pause
exit /b 1

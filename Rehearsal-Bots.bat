@echo off
title Party Arena rehearsal bots
cd /d "%~dp0"
echo.
echo  REHEARSAL ONLY. Bots register every unregistered roster entry and play automatically.
echo  Use a PRACTICE roster. Afterwards: dashboard - Reset everything - import the real roster.
echo  Start-Party-Arena.bat must already be running.
echo.
set /p KEEP=How many roster entries should be left for real phones? [0]: 
if "%KEEP%"=="" set KEEP=0
node tools/rehearsal-bots.js --keep %KEEP%
pause

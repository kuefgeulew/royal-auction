@echo off
title Party Arena tests
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Run Start-Party-Arena.bat first for instructions.
  pause
  exit /b 1
)
node --test tests/engine.test.js tests/roster.test.js tests/server.test.js
set RC=%errorlevel%
echo.
if not "%RC%"=="0" (echo SOME TESTS FAILED - see above.) else (echo ALL TESTS PASSED.)
pause

@echo off
cd /d "%~dp0"
where py >nul 2>&1
if errorlevel 1 (
  echo Please install Python 3.11 or newer from https://www.python.org/downloads/windows/
  pause
  exit /b 1
)
py -3 "%~dp0trendify_desktop.py" --setup
pause

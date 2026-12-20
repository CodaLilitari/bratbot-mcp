@echo off
setlocal
set "BRATBOT_WORKDIR=%~dp0"
set "APP=%LOCALAPPDATA%\BratbotMCP\panel-build\bin\Bratbot\release\Bratbot.exe"
if not exist "%APP%" (
  echo Run Build-Windows.ps1 with PowerShell 7 from this folder.
  pause
  exit /b 1
)
start "" "%APP%" --in-sight

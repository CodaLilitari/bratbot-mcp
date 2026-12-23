@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_DEBUG="
set "DEBUG="
set "NODE=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE%" set "NODE=node.exe"
"%NODE%" "%~dp0chatgpt.mjs" %*
if errorlevel 1 pause

@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_DEBUG="
set "DEBUG="
set "NODE=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE%" set "NODE=node.exe"
if /i "%~1"=="--fixture" goto simulate
echo Bratbot  -  Stock X1 OMNI read-only check
echo Sign in only through the private Windows prompt. No movement will be sent.
echo The check includes two position samples if the robot responds.
"%NODE%" "%~dp0probe.mjs" --read-only --feedback
set "result=%errorlevel%"
if "%result%"=="0" echo Read completed.
if "%result%"=="3" echo Partial result. Check the available readings above.
if not "%result%"=="0" if not "%result%"=="3" echo Check failed or cancelled.
pause
exit /b %result%
:simulate
"%NODE%" "%~dp0probe.mjs" --fixture --feedback
exit /b %errorlevel%

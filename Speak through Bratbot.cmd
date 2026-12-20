@echo off
setlocal
pushd "%~dp0" || exit /b 1
echo This opens Live View and speaks one line through Bratbot's speaker.
echo Use a short English sentence. The PC microphone stays off.
node native\verify-speech.mjs --prompt
set "result=%errorlevel%"
popd
pause
exit /b %result%

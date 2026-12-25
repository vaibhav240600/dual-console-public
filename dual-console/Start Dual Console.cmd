@echo off
setlocal
title Dual Console
pushd "%~dp0"
"C:\Program Files\nodejs\node.exe" server.mjs --open
if errorlevel 1 pause
popd

@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\Satura Space.exe" "%~dp0satura.mjs" --app %*

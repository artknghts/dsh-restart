@echo off
rem dsh-restart 脚本版入口：把参数原样交给 restart-dsh.ps1
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-dsh.ps1" %*
exit /b %ERRORLEVEL%
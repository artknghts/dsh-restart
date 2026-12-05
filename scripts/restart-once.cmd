@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\dsh-test\repos\dsh-restart\scripts\restart.ps1" -DelaySeconds 15 -Reason "load-0.3.4-diag" -RelaunchScript "D:\dsh-test\repos\dsh-restart\scripts\relaunch.ps1"

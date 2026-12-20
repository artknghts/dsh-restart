' relaunch-hidden.vbs - run relaunch.ps1 with no console window
' Usage: wscript.exe //B //Nologo relaunch-hidden.vbs "<path to relaunch.ps1>" "<reason>"
Option Explicit
Dim sh, ps1, reason, cmd
If WScript.Arguments.Count < 1 Then WScript.Quit 2
ps1 = WScript.Arguments(0)
reason = ""
If WScript.Arguments.Count >= 2 Then reason = WScript.Arguments(1)
Set sh = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & ps1 & Chr(34)
If Len(reason) > 0 Then cmd = cmd & " -Reason " & Chr(34) & Replace(reason, Chr(34), "'") & Chr(34)
sh.Run cmd, 0, False

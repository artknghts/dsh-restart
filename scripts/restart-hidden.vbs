' restart-hidden.vbs - run restart.ps1 with no console window (front half of the restart)
' Usage: wscript.exe //B //Nologo restart-hidden.vbs "<restart.ps1>" <DelaySeconds> <RelaunchDelay> <GracefulWait> "<Reason>" "<RelaunchScript>" "<FromTicket>"
' wscript.exe is a GUI-subsystem host, so no console is created; WshShell.Run with style 0
' (plus -WindowStyle Hidden) keeps powershell.exe hidden even when Windows Terminal is the default host.
' Arguments are passed one by one (not as a pre-joined string) so spaces and quotes in the reason survive.
Option Explicit
Dim sh, ps1, d, r, g, reason, relaunch, ticket, cmd
If WScript.Arguments.Count < 7 Then WScript.Quit 2
ps1 = WScript.Arguments(0)
d = WScript.Arguments(1)
r = WScript.Arguments(2)
g = WScript.Arguments(3)
reason = WScript.Arguments(4)
relaunch = WScript.Arguments(5)
ticket = WScript.Arguments(6)
Set sh = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & ps1 & Chr(34) & _
      " -DelaySeconds " & d & " -RelaunchDelay " & r & " -GracefulWait " & g & _
      " -Reason " & Chr(34) & Replace(reason, Chr(34), "'") & Chr(34) & _
      " -RelaunchScript " & Chr(34) & relaunch & Chr(34) & _
      " -FromTicket " & Chr(34) & ticket & Chr(34)
sh.Run cmd, 0, False

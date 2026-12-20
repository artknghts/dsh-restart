param(
  [int]$DelaySeconds = -1,   # 前摇；-1 = 用配置文件（默认 10）
  [int]$RelaunchDelay = -1,  # 后摇；-1 = 用配置文件（默认 20）
  [int]$GracefulWait = -1,   # 体面退出等待；-1 = 用配置文件（默认 5）
  [string]$Reason = '',
  [string]$RelaunchScript = '',
  [string]$FromTicket = ''   # 工作票标记：插件工具传入；手工跑脚本时为空
)
. (Join-Path $PSScriptRoot 'dsh-restart-config.ps1')
. (Join-Path $PSScriptRoot 'dsh-restart-cycle.ps1')
$cfg = Get-DshRestartConfig
if ($DelaySeconds -lt 0) { $DelaySeconds = $cfg.preDelaySec }
if ($RelaunchDelay -lt 0) { $RelaunchDelay = $cfg.relaunchDelaySec }
if ($GracefulWait -lt 0) { $GracefulWait = $cfg.gracefulWaitSec }

$home_ = if ($env:DSH_HOME) { $env:DSH_HOME } elseif (Test-Path 'D:\.dsh\profiles') { 'D:\.dsh' } else { Join-Path $env:USERPROFILE '.dsh' }
$log = Join-Path $home_ 'restart-dsh.log'
function Say([string]$m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Add-Content -Path $log -Encoding UTF8 }
$name = 'DeepSeek Harness'

Say "收到重启请求：前摇 ${DelaySeconds}s / 后摇 ${RelaunchDelay}s / 体面等待 ${GracefulWait}s，原因='$Reason'"
Say ("配置：" + $cfg.configPath + "（存在=" + $cfg.configExists + "，restoreDraft=" + $cfg.restoreDraft + "）")
if ([string]::IsNullOrWhiteSpace($FromTicket)) {
    Say '提醒：本次不是工作票（restart_dsh 工具）触发的，是直接跑的脚本 —— 调用方必须先确认回复已完整输出'
} else {
    Say "工作票标记：$FromTicket"
}
[void](Set-DshRestartStage 'scriptStart')

if (-not $RelaunchScript) { Say '缺少 -RelaunchScript，放弃'; Add-DshRestartFailure 'close' '缺少 -RelaunchScript，放弃'; return }

# 前摇：调用方可能还在流式输出，等够再动手
if ($DelaySeconds -gt 0) { Say "前摇：等 ${DelaySeconds}s 再关进程"; Start-Sleep -Seconds $DelaySeconds }

[void](Set-DshRestartStage 'closeStart')
$procs = Get-Process -Name $name -ErrorAction SilentlyContinue
if ($procs) {
    Say ("请求优雅关闭 " + @($procs).Count + " 个进程")
    foreach ($p in @($procs)) { try { [void]$p.CloseMainWindow() } catch { } }
    $deadline = (Get-Date).AddSeconds($GracefulWait)
    while ((Get-Date) -lt $deadline -and (Get-Process -Name $name -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 300 }
    $left = Get-Process -Name $name -ErrorAction SilentlyContinue
    if ($left) {
        Say ("仍有 " + @($left).Count + " 个未退出，强制结束（Electron 被杀可能弹错误框，属已知限制）")
        foreach ($p in @($left)) { try { $p.Kill() } catch { } }
    }
    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline -and (Get-Process -Name $name -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 300 }
    if (Get-Process -Name $name -ErrorAction SilentlyContinue) { Say '仍有进程残留，放弃拉起（避免双实例）'; Add-DshRestartFailure 'exit' '强制结束并等 20 秒后仍有进程残留，放弃拉起（避免双实例）'; return }
}
[void](Set-DshRestartStage 'allExited')
Say '进程已全部退出'

# 后摇：死透了再隔一会儿拉起，别跟残留句柄抢
$when = (Get-Date).AddSeconds($RelaunchDelay)
$reasonSafe = ($Reason -replace '"', "'")
$vbs = Join-Path (Split-Path -Parent $RelaunchScript) 'relaunch-hidden.vbs'
if (Test-Path -LiteralPath $vbs) {
    # wscript.exe is a GUI-subsystem host: no console window at all (relaunch.ps1 itself runs hidden)
    $act = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('//B //Nologo "' + $vbs + '" "' + $RelaunchScript + '" "' + $reasonSafe + '"')
} else {
    # fallback when scripts dir was synced by an older version (no vbs yet)
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $RelaunchScript + '" -Reason "' + $reasonSafe + '"')
}
$trg = New-ScheduledTaskTrigger -Once -At $when
Register-ScheduledTask -TaskName 'DshRelaunchOnce' -Action $act -Trigger $trg -Force -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable) | Out-Null
Say ("已登记一次性任务 DshRelaunchOnce，计划 " + $when.ToString('HH:mm:ss') + ' 拉起')
[void](Set-DshRestartStage 'taskRegistered')
Say '脚本结束'
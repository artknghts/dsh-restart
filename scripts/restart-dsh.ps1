<#
  脚本版入口（不需要装插件）。
  用法：
    .\scripts\restart-dsh.ps1 -Reason "装了新插件要重载"
    .\scripts\restart-dsh.ps1 -Reason "继续干活" -Pending "1) 看日志 2) 跑一次验收"
    .\scripts\restart-dsh.ps1 -Reason "立刻" -PreDelay 0 -PostDelay 25
  注意：脚本版没有设置面板，节奏/路径只能改 $DSH_HOME\restart-dsh\config.json（或这里传参）。
#>
param(
  [string]$Reason = '',
  [string]$Pending = '',
  [int]$PreDelay = -1,
  [int]$PostDelay = -1,
  [int]$GracefulWait = -1,
  [switch]$NoPending
)
. (Join-Path $PSScriptRoot 'dsh-restart-config.ps1')
$cfg = Get-DshRestartConfig
$home_ = if ($env:DSH_HOME) { $env:DSH_HOME } elseif (Test-Path 'D:\.dsh\profiles') { 'D:\.dsh' } else { Join-Path $env:USERPROFILE '.dsh' }
$log = Join-Path $home_ 'restart-dsh.log'
function Say([string]$m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Add-Content -Path $log -Encoding UTF8 }

if ($PreDelay -lt 0) { $PreDelay = $cfg.preDelaySec }
if ($PostDelay -lt 0) { $PostDelay = $cfg.relaunchDelaySec }
if ($GracefulWait -lt 0) { $GracefulWait = $cfg.gracefulWaitSec }

Say "脚本版：收到重启请求，原因='$Reason'"

if (-not $NoPending -and -not [string]::IsNullOrWhiteSpace($Pending)) {
  $pPath = if ($cfg.pendingPath) { $cfg.pendingPath } else { Join-Path (Join-Path $home_ 'restart-dsh') 'pending\restart-pending.json' }
New-Item -ItemType Directory -Force -Path (Split-Path $pPath) | Out-Null
  $rec = [ordered]@{
    version   = 1
    createdAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    reason    = $Reason
    pending   = $Pending
    cwd       = (Get-Location).Path
    sessionId = ''
  }
  New-Item -ItemType Directory -Path (Split-Path -Parent $pPath) -Force | Out-Null
  [IO.File]::WriteAllText($pPath, ($rec | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
  Say ("脚本版：已写接续记录 " + $pPath + "（注意：脚本版不会往工作区 AGENTS.md 注入，新会话要自己 pending_read 或看文件）")
}

$restart = Join-Path $PSScriptRoot 'restart.ps1'
$relaunch = Join-Path $PSScriptRoot 'relaunch.ps1'
$args = @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File', $restart,
          '-DelaySeconds', $PreDelay, '-RelaunchDelay', $PostDelay, '-GracefulWait', $GracefulWait,
          '-Reason', ($Reason -replace '"', "'"), '-RelaunchScript', $relaunch)
Start-Process -FilePath 'cmd.exe' -ArgumentList (@('/c','powershell.exe') + $args) -WindowStyle Hidden
Say ("脚本版：已把重启交给独立进程，前摇 ${PreDelay}s / 后摇 ${PostDelay}s")
Write-Host ("已安排重启：前摇 ${PreDelay}s，后摇 ${PostDelay}s。日志：$log")
Write-Host "脚本版没有设置面板——节奏和其它项请改 $($cfg.configPath)"
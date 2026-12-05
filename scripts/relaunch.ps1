param([string]$Reason = '')
. (Join-Path $PSScriptRoot 'dsh-restart-config.ps1')
$cfg = Get-DshRestartConfig
$home_ = if ($env:DSH_HOME) { $env:DSH_HOME } elseif (Test-Path 'D:\.dsh\profiles') { 'D:\.dsh' } else { Join-Path $env:USERPROFILE '.dsh' }
$log = Join-Path $home_ 'restart-dsh.log'
function Say([string]$m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  [relaunch] $m" | Add-Content -Path $log -Encoding UTF8 }
$exe = $cfg.exePath
Say "由计划任务启动，原因='$Reason'"
Say ("可执行文件：" + $exe + "（来自 " + $(if ($cfg.configExists) { '配置文件' } else { '内置默认值' }) + "）")
$busy = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($busy) { Say ("已有实例在跑（PID " + ((@($busy) | ForEach-Object { $_.Id }) -join ',') + "），放弃启动"); return }
if (-not (Test-Path $exe)) { Say ("找不到可执行文件：" + $exe); return }
try {
    Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $exe + '"')
    Say '已通过 explorer 脱离启动（不继承控制台）'
} catch { Say ("启动失败：" + $_.Exception.Message) }
Start-Sleep -Seconds 10
$p = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($p) { Say ("10 秒后可见进程：" + ((@($p) | ForEach-Object { $_.Id }) -join ',')) } else { Say '10 秒后仍无进程' }
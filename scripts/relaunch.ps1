param([string]$Reason = '')
$logDir = Join-Path $env:USERPROFILE '.dsh-restart'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'restart.log'
function Say([string]$m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  [relaunch] $m" | Add-Content -Path $log -Encoding UTF8 }
$exe = 'D:\deepseek H\DeepSeek Harness.exe'
Say "由计划任务启动，原因='$Reason'"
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
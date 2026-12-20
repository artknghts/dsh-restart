param([string]$Reason = '')
. (Join-Path $PSScriptRoot 'dsh-restart-config.ps1')
. (Join-Path $PSScriptRoot 'dsh-restart-cycle.ps1')
$cfg = Get-DshRestartConfig
$home_ = if ($env:DSH_HOME) { $env:DSH_HOME } elseif (Test-Path 'D:\.dsh\profiles') { 'D:\.dsh' } else { Join-Path $env:USERPROFILE '.dsh' }
$log = Join-Path $home_ 'restart-dsh.log'
function Say([string]$m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  [relaunch] $m" | Add-Content -Path $log -Encoding UTF8 }
$exe = $cfg.exePath
Say "由计划任务启动，原因='$Reason'"
Say ("可执行文件：" + $exe + "（来自 " + $(if ($cfg.configExists) { '配置文件' } else { '内置默认值' }) + "）")
[void](Set-DshRestartStage 'relaunchStart')
$busy = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($busy) { Say ("已有实例在跑（PID " + ((@($busy) | ForEach-Object { $_.Id }) -join ',') + "），放弃启动"); Add-DshRestartFailure 'launch' '计划任务要拉起时已有实例在跑，放弃启动'; return }
if (-not (Test-Path $exe)) { Say ("找不到可执行文件：" + $exe); Add-DshRestartFailure 'launch' ('找不到可执行文件：' + $exe); return }
function Try-StartApp {
    try { Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $exe + '"'); Say '已通过 explorer 脱离启动（不继承控制台）'; return $true }
    catch { Say ("启动失败：" + $_.Exception.Message); return $false }
}
function Find-Windowed {
    $ps = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
    if ($ps) { foreach ($x in @($ps)) { try { if ($x.MainWindowHandle -ne 0) { return $x } } catch {} } }
    return $null
}
function Write-FailureFile([string]$why) {
    try {
        $f = Join-Path (Join-Path (Get-DshRestartHome) 'restart-dsh') 'last-failure.txt'
        [System.IO.File]::WriteAllText($f, ((Get-Date).ToString('o') + "  $why"), (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
}
Try-StartApp | Out-Null
# 等进程出现（最多 60 秒）
$app = $null
$deadline = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $deadline -and -not $app) {
    Start-Sleep -Milliseconds 700
    $ps = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
    if ($ps) { $app = @($ps) | Select-Object -First 1 }
}
if ($app) {
    [void](Set-DshRestartStage 'appSeen')
    Say ("拉起后见到进程（PID " + $app.Id + "）")
} else {
    Say '拉起后 60 秒仍无进程，重试一次'
    $why = '拉起后 60 秒仍无进程，已重试一次'
    Add-DshRestartFailure 'launch' $why
    Try-StartApp | Out-Null
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline -and -not $app) {
        Start-Sleep -Milliseconds 700
        $ps = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
        if ($ps) { $app = @($ps) | Select-Object -First 1 }
    }
    if ($app) { [void](Set-DshRestartStage 'appSeen'); Say ("重试后见到进程（PID " + $app.Id + "）") }
}
if (-not $app) {
    Say '失败分支：重试后仍无进程，放弃。'
    $why = '拉起后 60 秒无进程，重试一次后 60 秒仍无进程'
    Add-DshRestartFailure 'launch' $why
    Write-FailureFile $why
    return
}
# 等主窗口出现（最多 60 秒）
$win = Find-Windowed
if (-not $win) {
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline -and -not $win) { Start-Sleep -Milliseconds 700; $win = Find-Windowed }
}
if ($win) {
    [void](Set-DshRestartStage 'windowSeen')
    Say ("见到主窗口（PID " + $win.Id + "）")
    return
}
# 失败分支：有进程但 60 秒无窗口 → 重新 Start-Process 一次 → 再等 60 秒
Say '拉起后 60 秒无主窗口，重新 Start-Process 一次'
$why = '拉起后 60 秒无主窗口，已重新 Start-Process 一次'
Add-DshRestartFailure 'window' $why
Try-StartApp | Out-Null
$deadline = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $deadline -and -not $win) { Start-Sleep -Milliseconds 700; $win = Find-Windowed }
if ($win) { [void](Set-DshRestartStage 'windowSeen'); Say ("重试后见到主窗口（PID " + $win.Id + "）"); return }
Say '失败分支：拉起后 120 秒仍无主窗口，放弃。'
$why = '拉起后 60 秒无主窗口，重试一次后 120 秒仍无主窗口'
Add-DshRestartFailure 'window' $why
Write-FailureFile $why

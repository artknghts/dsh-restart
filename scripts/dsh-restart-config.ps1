# 配置读取：$DSH_HOME\restart-dsh\config.json。脚本版和插件版读的是同一份配置。
# 用户手改这个文件即可调节奏；这里只做「读出来 + 补默认值」，不写回。
function Get-DshRestartConfig {
  $home_ = if ($env:DSH_HOME) { $env:DSH_HOME } elseif (Test-Path 'D:\.dsh\profiles') { 'D:\.dsh' } else { Join-Path $env:USERPROFILE '.dsh' }
  $path = Join-Path (Join-Path $home_ 'restart-dsh') 'config.json'
  $c = [ordered]@{
    preDelaySec      = 10
    relaunchDelaySec = 20
    gracefulWaitSec  = 5
    restoreDraft     = 'off'
    pendingTtlMinutes = 30
    coldKeepDays     = 7
    exePath          = 'D:\deepseek H\DeepSeek Harness.exe'
    pendingPath      = ''
    configPath       = $path
    configExists     = $false
  }
  if (Test-Path $path) {
    try {
      $j = Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($k in @('preDelaySec','relaunchDelaySec','gracefulWaitSec','coldKeepDays')) {
        if ($null -ne $j.$k) { $v = [int]$j.$k; if ($v -ge 0) { $c[$k] = $v } }
      }
      # 热备时长按分钟存（0.9.6 起）。0.9.0–0.9.5 存的是小时制 pendingTtlHours，读到就乘 60 迁过来。
      $ttlMin = $null
      if ($null -ne $j.pendingTtlMinutes) {
        $m = 0.0
        if ([double]::TryParse("$($j.pendingTtlMinutes)", [ref]$m) -and $m -ge 0) { $ttlMin = $m }
      }
      if ($null -eq $ttlMin -and $null -ne $j.pendingTtlHours) {
        $h = 0.0
        if ([double]::TryParse("$($j.pendingTtlHours)", [ref]$h) -and $h -ge 0) { $ttlMin = $h * 60 }
      }
      if ($null -ne $ttlMin) {
        # 0.9.0 之前没有 coldKeepDays 字段，老配置里的 6 小时是「过期就不回填」的老语义，统一回到 30 分钟
        if ($null -eq $j.coldKeepDays -and $ttlMin -ge 360) { $ttlMin = 30 }
        $c.pendingTtlMinutes = [Math]::Round($ttlMin, 2)
      }
      foreach ($k in @('restoreDraft','exePath','pendingPath')) {
        if ($null -ne $j.$k -and "$($j.$k)".Trim() -ne '') { $c[$k] = "$($j.$k)".Trim() }
      }
      $c.configExists = $true
    } catch { }
  }
  [pscustomobject]$c
}

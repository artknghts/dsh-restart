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
    pendingTtlHours  = 0.5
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
      # 热备时长是小数（0.5 = 30 分钟），不能取整，否则 0.5 会变成 0
      if ($null -ne $j.pendingTtlHours) {
        $h = 0.0
        if ([double]::TryParse("$($j.pendingTtlHours)", [ref]$h) -and $h -gt 0) { $c.pendingTtlHours = [Math]::Round($h, 2) }
      }
      foreach ($k in @('restoreDraft','exePath','pendingPath')) {
        if ($null -ne $j.$k -and "$($j.$k)".Trim() -ne '') { $c[$k] = "$($j.$k)".Trim() }
      }
      $c.configExists = $true
    } catch { }
  }
  [pscustomobject]$c
}

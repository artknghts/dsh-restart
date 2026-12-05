# 配置读取：$DSH_HOME\restart-dsh\config.json。脚本版用户手改这个文件即可调整节奏。
function Get-DshRestartConfig {
  $home_ = if ($env:DSH_HOME) { $env:DSH_HOME } elseif (Test-Path 'D:\.dsh\profiles') { 'D:\.dsh' } else { Join-Path $env:USERPROFILE '.dsh' }
  $path = Join-Path (Join-Path $home_ 'restart-dsh') 'config.json'
  $c = [ordered]@{
    preDelaySec      = 10
    relaunchDelaySec = 20
    gracefulWaitSec  = 5
    restoreDraft     = 'off'
    pendingTtlHours  = 6
    exePath          = 'D:\deepseek H\DeepSeek Harness.exe'
    pendingPath      = ''
    configPath       = $path
    configExists     = $false
  }
  if (Test-Path $path) {
    try {
      $j = Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json
      foreach ($k in @('preDelaySec','relaunchDelaySec','gracefulWaitSec','pendingTtlHours')) {
        if ($null -ne $j.$k) { $v = [int]$j.$k; if ($v -ge 0) { $c[$k] = $v } }
      }
      foreach ($k in @('restoreDraft','exePath','pendingPath')) {
        if ($null -ne $j.$k -and "$($j.$k)".Trim() -ne '') { $c[$k] = "$($j.$k)".Trim() }
      }
      $c.configExists = $true
    } catch { }
  }
  [pscustomobject]$c
}
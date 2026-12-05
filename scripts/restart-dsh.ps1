<#
  脚本版入口（不需要装插件，也不依赖 DSH 进程）。
  和插件版共用同一份配置与接续目录，两边的记录互相看得见。

  重启：
    .\scripts\restart-dsh.ps1 -Reason "装了新插件要重载"
    .\scripts\restart-dsh.ps1 -Reason "继续干活" -Pending "1) 看日志 2) 跑一次验收"
    .\scripts\restart-dsh.ps1 -Reason "立刻" -PreDelay 0 -PostDelay 25

  接续记录：
    .\scripts\restart-dsh.ps1 -List                 # 列热备 + 冷备
    .\scripts\restart-dsh.ps1 -Read                 # 读热备（超时的已自动转冷备）
    .\scripts\restart-dsh.ps1 -Read -Cold           # 读冷备（用户明确要求时才用）
    .\scripts\restart-dsh.ps1 -Read -Clear          # 读出来并清掉（顺带清 AGENTS.md 标记块）
    .\scripts\restart-dsh.ps1 -Clear                # 只清当前工作区的热备
    .\scripts\restart-dsh.ps1 -Clear -All           # 清全部热备
    .\scripts\restart-dsh.ps1 -Clear -ColdOnly      # 清全部冷备
    .\scripts\restart-dsh.ps1 -WriteOnly -Pending "..."   # 只写接续，不重启

  节奏/路径：改 $DSH_HOME\restart-dsh\config.json，或在重启参数里临时覆盖。
#>
param(
  [string]$Reason = '',
  [string]$Pending = '',
  [int]$PreDelay = -1,
  [int]$PostDelay = -1,
  [int]$GracefulWait = -1,
  [switch]$NoPending,
  [switch]$WriteOnly,
  [switch]$List,
  [switch]$Read,
  [switch]$Cold,
  [switch]$Clear,
  [switch]$All,
  [switch]$ColdOnly
)

. (Join-Path $PSScriptRoot 'dsh-restart-config.ps1')
. (Join-Path $PSScriptRoot 'dsh-restart-pending.ps1')

$cfg = Get-DshRestartConfig
$home_ = Get-DshHome
$log = Join-Path $home_ 'restart-dsh.log'
function Say([string]$m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Add-Content -Path $log -Encoding UTF8 }
function Show-Rec($rec) {
  $heat = if ("$($rec.heat)" -eq 'cold') { '冷备' } else { '热备' }
  $mins = [Math]::Round($rec.ageMs / 60000, 1)
  "  [$heat] $(Format-DshTime $rec)  工作区=$($rec.cwd)  已过 ${mins} 分钟"
  "    原因：$($rec.reason)"
  "    待做：$($rec.pending)"
  ''
}

# ---------- 只读/清理动作 ----------
if ($List) {
  Invoke-DshPendingMigrate $cfg | Out-Null
  $moved = Invoke-DshPromoteExpired $cfg
  $purged = Invoke-DshPurgeCold $cfg
  $hotRecs = @(Get-DshRecordsIn (Get-DshHotDir $cfg))
  $coldRecs = @(Get-DshRecordsIn (Get-DshColdDir $cfg))
  $ttlMin = [Math]::Round((Get-DshHotMs $cfg) / 60000, 0)
  $coldDays = [Math]::Round((Get-DshColdMs $cfg) / 86400000, 0)
  "接续记录目录：$(Get-DshPendingRoot $cfg)"
  "热备（$ttlMin 分钟内一定读）：$($hotRecs.Count) 条"
  foreach ($r in $hotRecs) { Show-Rec $r }
  "冷备（留 $coldDays 天，要你明确说「读取接续文件」才读）：$($coldRecs.Count) 条"
  foreach ($r in $coldRecs) { Show-Rec $r }
  if ($moved.Count -gt 0) { "（本次有 $($moved.Count) 条超时热备转入冷备）" }
  if ($purged.Count -gt 0) { "（本次清掉 $($purged.Count) 条过期冷备）" }
  return
}
if ($Read) {
  $rec = Get-DshPendingRecord $cfg -Cold:$Cold
  if (-not $rec) {
    if ($Cold) { "当前没有冷备记录。（热备超时后才会转进冷备）" } else { "当前没有待执行记录。" }
    return
  }
  "接续文件（$(if ($Cold) { '冷备' } else { '热备' })）："
  "  写入时间：$(Format-DshTime $rec)"
  "  工作区：  $($rec.cwd)"
  "  原因：    $($rec.reason)"
  "  文件：    $($rec.path)"
  ''
  "$($rec.pending)"
  if ($Clear) {
    Remove-Item $rec.path -Force -ErrorAction SilentlyContinue
    if ("$($rec.heat)" -ne 'cold') {
      $left = @(Get-DshRecordsIn (Get-DshHotDir $cfg) | Where-Object { "$($_.cwd)".ToLower() -eq "$($rec.cwd)".ToLower() })
      if ($left.Count -eq 0) { Remove-DshAgentsBlock $rec.cwd | Out-Null }
      else { Set-DshAgentsBlock $rec.cwd $left | Out-Null }
    }
    ''
    "已清除这条接续记录。"
  }
  return
}
if ($Clear) {
  $removed = @(Remove-DshPendingRecords $cfg -All:$All -ColdOnly:$ColdOnly)
  if ($removed.Count -eq 0) { "没有可清除的记录。" }
  else {
    foreach ($r in $removed) { "已删除：$($r.path)" }
    if (-not $ColdOnly) {
      foreach ($cwd in ($removed | ForEach-Object { $_.cwd } | Select-Object -Unique)) {
        $left = @(Get-DshRecordsIn (Get-DshHotDir $cfg) | Where-Object { "$($_.cwd)".ToLower() -eq "$cwd".ToLower() })
        if ($left.Count -eq 0) { Remove-DshAgentsBlock $cwd | Out-Null } else { Set-DshAgentsBlock $cwd $left | Out-Null }
      }
    }
    "共删除 $($removed.Count) 条。"
  }
  return
}

# ---------- 重启 ----------
if ($PreDelay -lt 0) { $PreDelay = $cfg.preDelaySec }
if ($PostDelay -lt 0) { $PostDelay = $cfg.relaunchDelaySec }
if ($GracefulWait -lt 0) { $GracefulWait = $cfg.gracefulWaitSec }

Say "脚本版：收到重启请求，原因='$Reason'"

if (-not $NoPending -and -not [string]::IsNullOrWhiteSpace($Pending)) {
  $here = (Get-Location).Path
  $path = Write-DshPendingRecord $cfg $Reason $Pending $here
  $siblings = @(Get-DshRecordsIn (Get-DshHotDir $cfg) | Where-Object { "$($_.cwd)".ToLower() -eq $here.ToLower() })
  if (Set-DshAgentsBlock $here $siblings) {
    Say ("脚本版：已写接续记录 " + $path + "，并注入了 " + (Join-Path $here 'AGENTS.md'))
  } else {
    Say ("脚本版：已写接续记录 " + $path + "（AGENTS.md 注入失败，新会话请直接 pending_read 或看文件）")
  }
}

if ($WriteOnly) {
  Write-Host "只写接续记录，没有重启（-WriteOnly）。位置：$(Get-DshPendingRoot $cfg)"
  return
}

$restart = Join-Path $PSScriptRoot 'restart.ps1'
$relaunch = Join-Path $PSScriptRoot 'relaunch.ps1'
$psArgs = @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File', $restart,
            '-DelaySeconds', $PreDelay, '-RelaunchDelay', $PostDelay, '-GracefulWait', $GracefulWait,
            '-Reason', ($Reason -replace '"', "'"), '-RelaunchScript', $relaunch)
Start-Process -FilePath 'cmd.exe' -ArgumentList (@('/c','powershell.exe') + $psArgs) -WindowStyle Hidden
Say ("脚本版：已把重启交给独立进程，前摇 ${PreDelay}s / 后摇 ${PostDelay}s")
Write-Host ("已安排重启：前摇 ${PreDelay}s，后摇 ${PostDelay}s。日志：$log")
Write-Host "脚本版没有设置面板——节奏和其它项请改 $($cfg.configPath)"

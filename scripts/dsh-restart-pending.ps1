# 接续记录：热备/冷备两档，脚本版和插件版共用同一套目录与语义。
#
#   hot/  —— 默认 30 分钟。没超时的话，不管回填档是什么都会读。
#   cold/ —— 热备超时后自动搬进来，默认留 7 天，每天首次运行清一次过期的。
#            冷备不会自动读，只有用户明确说「读取接续文件」才读。
#
# 这个文件和 lib/pending.mjs 是同一套规则的两种写法：目录结构、记录字段、
# 文件键（sessionId，没有就用工作区路径的 sha1 前 12 位）、AGENTS.md 标记块都一致。
# 改动其中一边时，另一边要跟着改。

function Get-DshHome {
  if ($env:DSH_HOME -and $env:DSH_HOME.Trim() -ne '') { return $env:DSH_HOME }
  if (Test-Path 'D:\.dsh\profiles') { return 'D:\.dsh' }
  return (Join-Path $env:USERPROFILE '.dsh')
}

function Get-DshPendingRoot($cfg) {
  if ($cfg.pendingPath -and $cfg.pendingPath.Trim() -ne '') {
    $p = $cfg.pendingPath.Trim()
    if ([IO.Path]::IsPathRooted($p)) { $full = $p } else { $full = Join-Path (Get-DshHome) $p }
    if ($full.ToLower().EndsWith('.json')) { return (Split-Path -Parent $full) }
    return $full
  }
  return (Join-Path (Get-DshHome) 'restart-dsh\pending')
}

function Get-DshHotDir($cfg) { return (Join-Path (Get-DshPendingRoot $cfg) 'hot') }
function Get-DshColdDir($cfg) { return (Join-Path (Get-DshPendingRoot $cfg) 'cold') }

function Get-DshHotMs($cfg) {
  # 单位是分钟（0.9.6 起；配置层会把旧的 pendingTtlHours 迁过来）
  $m = 0.0
  if ($null -ne $cfg.pendingTtlMinutes) { $m = [double]$cfg.pendingTtlMinutes }
  if ($m -le 0) { $m = 30 }
  return [long]($m * 60 * 1000)
}

function Get-DshColdMs($cfg) {
  $d = 0
  if ($null -ne $cfg.coldKeepDays) { $d = [int]$cfg.coldKeepDays }
  if ($d -le 0) { $d = 7 }
  return [long]($d * 24 * 3600 * 1000)
}

# ConvertFrom-Json 会把 ISO 时间串变成 DateTime（还带本机文化格式），统一按 UTC 打出来
function Format-DshTime($rec) {
  $t = $rec.createdAt
  if ($t -is [datetime]) { return $t.ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss') + 'Z' }
  if ($null -ne $t -and "$t".Trim() -ne '') { return "$t" }
  return '未知时间'
}

function Get-DshRecordKey($rec) {
  if ($rec.sessionId -and "$($rec.sessionId)".Trim() -ne '') {
    return (("$($rec.sessionId)" -replace '[^A-Za-z0-9._-]+', '_').Trim('_'))
  }
  $sha = [System.Security.Cryptography.SHA1]::Create()
  try {
    $hash = ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("$($rec.cwd)")) | ForEach-Object { $_.ToString('x2') }) -join ''
  } finally { $sha.Dispose() }
  return 'cwd_' + $hash.Substring(0, 12)
}

function Read-DshPendingFile($path) {
  try {
    $rec = Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -eq $rec) { return $null }
    if ("$($rec.pending)".Trim() -eq '') { return $null }
    $t = [datetime]::MinValue
    try { $t = [datetime]::Parse("$($rec.createdAt)", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) } catch { }
    $age = [long]::MaxValue
    if ($t -ne [datetime]::MinValue) { $age = [long](((Get-Date).ToUniversalTime() - $t.ToUniversalTime()).TotalMilliseconds) }
    $rec | Add-Member -NotePropertyName path -NotePropertyValue $path -Force
    $rec | Add-Member -NotePropertyName ageMs -NotePropertyValue $age -Force
    return $rec
  } catch { return $null }
}

function Get-DshRecordsIn($dir) {
  if (-not (Test-Path $dir)) { return @() }
  $out = @()
  foreach ($f in (Get-ChildItem $dir -File -Filter '*.json' -ErrorAction SilentlyContinue)) {
    $r = Read-DshPendingFile $f.FullName
    if ($r) { $out += $r }
  }
  return @($out | Sort-Object { try { [datetime]::Parse("$($_.createdAt)") } catch { [datetime]::MinValue } } -Descending)
}

# 旧单文件 restart-pending.json 迁进 hot/，只做一次
function Invoke-DshPendingMigrate($cfg) {
  $legacy = Join-Path (Get-DshPendingRoot $cfg) 'restart-pending.json'
  if (-not (Test-Path $legacy)) { return $null }
  $rec = Read-DshPendingFile $legacy
  if (-not $rec) { try { Remove-Item $legacy -Force } catch { }; return $null }
  try {
    New-Item -ItemType Directory -Force -Path (Get-DshHotDir $cfg) | Out-Null
    $target = Join-Path (Get-DshHotDir $cfg) ((Get-DshRecordKey $rec) + '.json')
    $body = [ordered]@{
      version   = 2
      createdAt = "$($rec.createdAt)"
      reason    = "$($rec.reason)"
      pending   = "$($rec.pending)"
      cwd       = "$($rec.cwd)"
      sessionId = "$($rec.sessionId)"
      heat      = 'hot'
    }
    [IO.File]::WriteAllText($target, ($body | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
    Remove-Item $legacy -Force
    return $target
  } catch { return $null }
}

# 热备超时 → 搬进冷备
function Invoke-DshPromoteExpired($cfg) {
  $hotMs = Get-DshHotMs $cfg
  $moved = @()
  $cwds = @()
  foreach ($rec in (Get-DshRecordsIn (Get-DshHotDir $cfg))) {
    if ($rec.ageMs -lt $hotMs) { continue }
    try {
      New-Item -ItemType Directory -Force -Path (Get-DshColdDir $cfg) | Out-Null
      $stem = [IO.Path]::GetFileNameWithoutExtension($rec.path)
      $stamp = ("$($rec.createdAt)" -replace '[:.]', '-')
      $target = Join-Path (Get-DshColdDir $cfg) ($stem + '__' + $stamp + '.json')
      $body = [ordered]@{
        version   = 2
        createdAt = "$($rec.createdAt)"
        reason    = "$($rec.reason)"
        pending   = "$($rec.pending)"
        cwd       = "$($rec.cwd)"
        sessionId = "$($rec.sessionId)"
        heat      = 'cold'
        cold      = $true
        movedAt   = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
      }
      [IO.File]::WriteAllText($target, ($body | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
      Remove-Item $rec.path -Force
      $moved += $target
      $cwds += "$($rec.cwd)"
    } catch { }
  }
  # 搬走之后刷新那些工作区的 AGENTS.md：还有热备就写剩下的，没有了就把标记块删掉
  foreach ($cwd in ($cwds | Where-Object { $_ } | Select-Object -Unique)) {
    $left = @(Get-DshRecordsIn (Get-DshHotDir $cfg) | Where-Object { "$($_.cwd)".ToLower() -eq $cwd.ToLower() })
    if ($left.Count -eq 0) { Remove-DshAgentsBlock $cwd | Out-Null } else { Set-DshAgentsBlock $cwd $left | Out-Null }
  }
  return $moved
}

# 冷备清理：每天首次运行做一次（标记文件记日期）
function Invoke-DshPurgeCold($cfg) {
  $root = Get-DshPendingRoot $cfg
  $mark = Join-Path $root '.cold-purge'
  $today = (Get-Date).ToString('yyyy-MM-dd')
  if (Test-Path $mark) {
    $last = (Get-Content $mark -Raw -Encoding UTF8).Trim()
    if ($last -eq $today) { return @() }
  }
  $removed = @()
  $keep = Get-DshColdMs $cfg
  foreach ($rec in (Get-DshRecordsIn (Get-DshColdDir $cfg))) {
    if ($rec.ageMs -ge $keep) {
      try { Remove-Item $rec.path -Force; $removed += $rec.path } catch { }
    }
  }
  try {
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    [IO.File]::WriteAllText($mark, "$today`n", (New-Object System.Text.UTF8Encoding($false)))
  } catch { }
  return $removed
}

# 写一条热备记录（同一会话/工作区覆盖旧的）
function Write-DshPendingRecord($cfg, [string]$Reason, [string]$Pending, [string]$Cwd) {
  New-Item -ItemType Directory -Force -Path (Get-DshHotDir $cfg) | Out-Null
  $rec = [ordered]@{
    version   = 2
    createdAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    reason    = $Reason
    pending   = $Pending
    cwd       = $Cwd
    sessionId = ''
    heat      = 'hot'
  }
  $path = Join-Path (Get-DshHotDir $cfg) ((Get-DshRecordKey $rec) + '.json')
  [IO.File]::WriteAllText($path, ($rec | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
  return $path
}

# 读：默认只读热备，-Cold 才读冷备。选择顺序：工作区命中 → 最新一条。
function Get-DshPendingRecord($cfg, [switch]$Cold) {
  Invoke-DshPendingMigrate $cfg | Out-Null
  if ($Cold) {
    $list = Get-DshRecordsIn (Get-DshColdDir $cfg)
    if ($list.Count -eq 0) { return $null }
    return $list[0]
  }
  Invoke-DshPromoteExpired $cfg | Out-Null
  $hot = Get-DshRecordsIn (Get-DshHotDir $cfg)
  if ($hot.Count -eq 0) { return $null }
  $here = (Get-Location).Path
  foreach ($r in $hot) { if ("$($r.cwd)".ToLower() -eq $here.ToLower()) { return $r } }
  return $hot[0]
}

function Remove-DshPendingRecords($cfg, [switch]$All, [switch]$ColdOnly) {
  $removed = @()
  if ($ColdOnly) {
    foreach ($r in (Get-DshRecordsIn (Get-DshColdDir $cfg))) {
      try { Remove-Item $r.path -Force; $removed += $r } catch { }
    }
    return $removed
  }
  $here = (Get-Location).Path
  foreach ($r in (Get-DshRecordsIn (Get-DshHotDir $cfg))) {
    $hit = $All.IsPresent -or ("$($r.cwd)".ToLower() -eq $here.ToLower())
    if ($hit) { try { Remove-Item $r.path -Force; $removed += $r } catch { } }
  }
  return $removed
}

# ---- AGENTS.md 注入（标记块与插件版完全一致） ----

$script:DshMarkBegin = '<!-- dsh-restart:pending:begin -->'
$script:DshMarkEnd = '<!-- dsh-restart:pending:end -->'

function Format-DshPendingBlock($rec) {
  $why = ''
  if ("$($rec.reason)".Trim() -ne '') { $why = "（原因：$($rec.reason)）" }
  $head = "> **上一次会话在 $(Format-DshTime $rec) 重启前留下了一段待执行$why。**"
  $body = if ("$($rec.heat)" -eq 'cold') { '> 这条已转入冷备：不主动执行，用户明确说「读取接续文件」时才读。' } else { '> 请先读完它，再决定继续做什么；读完后调用 `pending_read`（`clear: true`）把它清掉。' }
  return @($head, $body, '', "$($rec.pending)".Trim()) -join "`n"
}

function Set-DshAgentsBlock([string]$Cwd, $Recs) {
  if (-not $Cwd) { return $false }
  $arr = @($Recs | Where-Object { $_ })
  if ($arr.Count -eq 0) { return $false }
  New-Item -ItemType Directory -Force -Path $Cwd | Out-Null
  $file = Join-Path $Cwd 'AGENTS.md'
  $text = ''
  if (Test-Path $file) { try { $text = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8) } catch { $text = '' } }
  $i = $text.IndexOf($script:DshMarkBegin)
  if ($i -ge 0) {
    $j = $text.IndexOf($script:DshMarkEnd, $i)
    if ($j -ge 0) { $text = $text.Substring(0, $i) + $text.Substring($j + $script:DshMarkEnd.Length) }
  }
  $cleaned = $text.TrimStart()
  $block = @($script:DshMarkBegin, (($arr | ForEach-Object { Format-DshPendingBlock $_ }) -join "`n`n"), $script:DshMarkEnd, '') -join "`n"
  $next = $block + $cleaned
  [IO.File]::WriteAllText($file, $next, (New-Object System.Text.UTF8Encoding($false)))
  return $true
}

function Remove-DshAgentsBlock([string]$Cwd) {
  if (-not $Cwd) { return $false }
  $file = Join-Path $Cwd 'AGENTS.md'
  if (-not (Test-Path $file)) { return $false }
  try { $text = [IO.File]::ReadAllText($file, [Text.Encoding]::UTF8) } catch { return $false }
  $i = $text.IndexOf($script:DshMarkBegin)
  if ($i -lt 0) { return $false }
  $j = $text.IndexOf($script:DshMarkEnd, $i)
  if ($j -lt 0) { return $false }
  $next = ($text.Substring(0, $i) + $text.Substring($j + $script:DshMarkEnd.Length)).TrimStart()
  if ($next.Trim() -eq '') { try { Remove-Item $file -Force } catch { }; return $true }
  [IO.File]::WriteAllText($file, $next, (New-Object System.Text.UTF8Encoding($false)))
  return $true
}

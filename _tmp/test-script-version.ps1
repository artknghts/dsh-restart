$ErrorActionPreference = 'Stop'
$root = 'D:\dsh-test\repos\dsh-restart'
$ps1 = Join-Path $root 'scripts\restart-dsh.ps1'
$tmp = Join-Path $env:TEMP ('dsh-rs-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$env:DSH_HOME = $tmp
$cfgDir = Join-Path $tmp 'restart-dsh'
New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null
$cfgFile = Join-Path $cfgDir 'config.json'
'{ "pendingTtlMinutes": 30, "coldKeepDays": 7 }' | Set-Content $cfgFile -Encoding ASCII
$wsA = Join-Path $tmp 'wsA'
$wsB = Join-Path $tmp 'wsB'
New-Item -ItemType Directory -Force -Path $wsA, $wsB | Out-Null
$fail = 0
function Ok($name, $cond) { if ($cond) { "PASS  $name" } else { "FAIL  $name"; $script:fail++ } }
function Run([string]$cwd, [string[]]$a) {
  Push-Location $cwd
  try { (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $ps1 @a 2>&1) -join "`n" } finally { Pop-Location }
}
function Age([string]$path) {
  # 把 createdAt 改成 2 小时前，模拟超时（不靠真的等 30 分钟）
  $j = Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json
  $j.createdAt = (Get-Date).ToUniversalTime().AddHours(-2).ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
  [IO.File]::WriteAllText($path, ($j | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
}

"DSH_HOME=$tmp"

$o = Run $wsA @('-WriteOnly', '-Reason', '测试A', '-Pending', 'A 的待办：看日志')
Ok '写 A 只写不重启' ($o -match '只写接续记录')
$hot = @(Get-ChildItem (Join-Path $cfgDir 'pending\hot') -File -ErrorAction SilentlyContinue)
Ok 'hot 下 1 个文件' ($hot.Count -eq 1)
$agentsA = Join-Path $wsA 'AGENTS.md'
$txtA = if (Test-Path $agentsA) { [IO.File]::ReadAllText($agentsA, [Text.Encoding]::UTF8) } else { '' }
Ok 'A 的 AGENTS.md 有标记块' ($txtA -match 'dsh-restart:pending:begin')
Ok 'A 的 AGENTS.md 含待办' ($txtA -match 'A 的待办')
if ($txtA -notmatch 'A 的待办') { "---- AGENTS.md ----"; $txtA; "--------------------" }

$o = Run $wsB @('-WriteOnly', '-Reason', '测试B', '-Pending', 'B 的待办：跑测试')
Ok '写 B' ($o -match '只写接续记录')

$o = Run $wsA @('-List')
Ok 'List 显示 2 条热备' ($o -match '热备（30 分钟内一定读）：2 条')

$o = Run $wsA @('-Read')
Ok 'Read 取到 A 的记录' ($o -match 'A 的待办')

$o = Run $wsB @('-Read')
Ok 'Read 在 B 取到 B 的记录' ($o -match 'B 的待办')

# 把两条热备都改老 2 小时，触发超时转冷备
Get-ChildItem (Join-Path $cfgDir 'pending\hot') -File | ForEach-Object { Age $_.FullName }
$o = Run $wsA @('-List')
Ok '超时后热备 0 条' ($o -match '热备（30 分钟内一定读）：0 条')
Ok '超时后冷备 2 条' ($o -match '冷备（留 7 天[^）]*）：2 条')
$txtA = if (Test-Path $agentsA) { [IO.File]::ReadAllText($agentsA, [Text.Encoding]::UTF8) } else { '' }
Ok '转冷备后 A 的 AGENTS.md 标记块已删' ($txtA -notmatch 'dsh-restart:pending:begin')

$o = Run $wsA @('-Read')
Ok '热备空了 Read 不返回旧记录' ($o -match '当前没有待执行记录')

$o = Run $wsA @('-Read', '-Cold')
Ok 'Cold 能读到冷备' ($o -match '接续文件（冷备）' -and $o -match '待办')

$o = Run $wsA @('-Clear', '-ColdOnly')
Ok 'ColdOnly 清掉 2 条' ($o -match '共删除 2 条')
$o = Run $wsA @('-List')
Ok '清完冷备 0 条' ($o -match '冷备（留 7 天[^）]*）：0 条')

Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
""
if ($fail -eq 0) { "全部通过" } else { "失败 $fail 项"; exit 1 }

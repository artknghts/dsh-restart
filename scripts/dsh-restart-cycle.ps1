# 1.1.0：阶段计时文件 $DSH_HOME/restart-dsh/last-cycle.json 的读写（restart.ps1 / relaunch.ps1 共用）
# 字段：id / startedAt / reason / sessionId / pendingId / health / stages{armed,trigger,scriptStart,closeStart,allExited,taskRegistered,relaunchStart,appSeen,windowSeen,apply,clientBoot,pendingInjected,autoSubmitted} / failures[{at,stage,why}]
function Get-DshRestartHome {
    if ($env:DSH_HOME) { return $env:DSH_HOME }
    if (Test-Path 'D:\.dsh\profiles') { return 'D:\.dsh' }
    return (Join-Path $env:USERPROFILE '.dsh')
}
function Get-DshRestartCycleFile {
    return (Join-Path (Join-Path (Get-DshRestartHome) 'restart-dsh') 'last-cycle.json')
}
function Read-DshRestartCycle {
    $f = Get-DshRestartCycleFile
    if (-not (Test-Path $f)) { return $null }
    try { return (Get-Content -Raw -Path $f -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}
function Write-DshRestartCycle($c) {
    $f = Get-DshRestartCycleFile
    try {
        $dir = Split-Path -Parent $f
        if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $json = $c | ConvertTo-Json -Depth 8
        [System.IO.File]::WriteAllText($f, $json, (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
}
function Set-DshRestartStage([string]$name, $at = $null) {
    $c = Read-DshRestartCycle
    if (-not $c) { return $null }
    $ts = if ($at -ne $null) { [string]$at } else { (Get-Date).ToString('o') }
    if (-not $c.stages) { $c | Add-Member -NotePropertyName stages -NotePropertyValue ([pscustomobject]@{}) -Force }
    $prop = $c.stages.PSObject.Properties[$name]
    if ($prop) { if ($null -eq $prop.Value) { $prop.Value = $ts } }
    else { $c.stages | Add-Member -NotePropertyName $name -NotePropertyValue $ts }
    Write-DshRestartCycle $c
    return $c
}
function Add-DshRestartFailure([string]$stage, [string]$why) {
    $c = Read-DshRestartCycle
    if (-not $c) { return }
    $arr = @()
    if ($c.failures) { $arr = @($c.failures) }
    $arr += [pscustomobject]@{ at = (Get-Date).ToString('o'); stage = $stage; why = $why }
    if ($c.PSObject.Properties['failures']) { $c.failures = $arr }
    else { $c | Add-Member -NotePropertyName failures -NotePropertyValue $arr -Force }
    Write-DshRestartCycle $c
}

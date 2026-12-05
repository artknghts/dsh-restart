<#
  把「脚本版实际读到的配置」原样打成 JSON，供设置面板的「重新读取」按钮用。
  只读，不改任何文件；和脚本版重启时走的是同一个 Get-DshRestartConfig，
  所以面板显示的就是脚本版真正会用的值（含老字段迁移和默认值补齐）。
#>
param([switch]$Pretty)

. (Join-Path $PSScriptRoot 'dsh-restart-config.ps1')

$cfg = Get-DshRestartConfig
if ($Pretty) { $cfg | ConvertTo-Json } else { $cfg | ConvertTo-Json -Compress }

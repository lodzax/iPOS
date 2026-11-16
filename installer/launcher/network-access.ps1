# Turns LAN access for Inventory POS on or off: sets HOST in config.env and adds/removes the Windows Firewall rule.
# Usage (as Administrator):  powershell -ExecutionPolicy Bypass -File network-access.ps1 -Mode on|off|remove
param([Parameter(Mandatory = $true)][ValidateSet('on', 'off', 'remove')][string]$Mode)
$ErrorActionPreference = 'Stop'
$ruleName = 'Inventory POS'
$cfg = Join-Path $env:ProgramData 'InventoryPOS\config.env'
if ($Mode -eq 'remove') {
  Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  exit 0
}
$lines = @()
if (Test-Path $cfg) { $lines = @(Get-Content -LiteralPath $cfg) }

$port = 3000
foreach ($l in $lines) { if ($l -match '^\s*PORT\s*=\s*(\d+)\s*$') { $port = [int]$Matches[1] } }
$hostValue = if ($Mode -eq 'on') { '0.0.0.0' } else { '127.0.0.1' }

$found = $false
$out = foreach ($l in $lines) {
  if ($l -match '^\s*HOST\s*=') { $found = $true; "HOST=$hostValue" } else { $l }
}
if (-not $found) { $out = @($out) + "HOST=$hostValue" }
Set-Content -LiteralPath $cfg -Value $out -Encoding ASCII

Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($Mode -eq 'on') {
  New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port `
    -Profile Private, Domain -Description 'Lets other computers on the local network open Inventory POS' | Out-Null
  Write-Host "Network access ON: port $port allowed on Private and Domain networks."
} else {
  Write-Host 'Network access OFF: this computer only.'
}

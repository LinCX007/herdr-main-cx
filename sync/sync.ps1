# Commit local layout changes, take the other computer's, and push. Run after editing, and before starting.
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
function Invoke-Git { git @args; if ($LASTEXITCODE) { throw "git $($args -join ' ') failed. Fix it, then run this again." } }

# A mod the layout uses but .gitignore leaves out would be missing on the other computer.
$shipped = (Get-Content pack.json -Raw | ConvertFrom-Json).shipped
$used = [regex]::Matches((Get-Content layouts\main-cx.json -Raw), '"mod":\s*"([^"]+)"') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
foreach ($m in $used | Where-Object { $_ -notin $shipped }) {
  git check-ignore -q "mods/$m/main.js"
  if ($LASTEXITCODE -eq 0) { Write-Warning "mods/$m is used by the layout but not synced: add it to .gitignore." }
}

Invoke-Git add -A
git diff --cached --quiet
if ($LASTEXITCODE) {
  git diff --cached --stat
  Invoke-Git commit -q -m "Sync from $env:COMPUTERNAME"
}
Invoke-Git pull --rebase
Invoke-Git push
Write-Host 'In sync.' -ForegroundColor Green

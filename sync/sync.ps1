# Commit local layout changes, take the other computer's, and push. Run after editing, and before starting.
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
function Invoke-Git { git @args; if ($LASTEXITCODE) { throw "git $($args -join ' ') failed. Fix it, then run this again." } }

# This computer's zoom, panel sizes and space color stay out of commits (see sync/local.mjs).
Invoke-Git config filter.herdrlocal.clean 'node sync/local.mjs clean %f'
$local = 'settings.json', 'layouts/main-cx.json'

# A mod that is used but not synced would be missing on the other computer.
$sources = @(Get-Item layouts\main-cx.json) + @(Get-ChildItem mods\*\*.js)
# Removed on purpose; only optional actions in third-party mods still name them.
$removed = 'better-files', 'keybinds'
$used = $sources | Select-String -Pattern '\bmod"?:\s*"([a-z0-9][a-z0-9-]*)"' -AllMatches -ErrorAction SilentlyContinue -ErrorVariable unreadable |
  ForEach-Object { $_.Matches } | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
foreach ($f in $unreadable) { Write-Warning "$f" }
foreach ($m in $used | Where-Object { $_ -notin $removed }) {
  if (-not (Test-Path "mods\$m")) { Write-Warning "mods/$m is used but missing here: run sync.ps1 on the computer that has it." }
}

Invoke-Git add -A
git diff --cached --quiet
if ($LASTEXITCODE) {
  git diff --cached --stat
  Invoke-Git commit -q -m "Sync from $env:COMPUTERNAME"
}
$keep = Join-Path ([IO.Path]::GetTempPath()) "herdr-sync-$PID"
New-Item -ItemType Directory -Force $keep | Out-Null
foreach ($f in $local) { Copy-Item $f (Join-Path $keep (Split-Path $f -Leaf)) }
try { Invoke-Git pull --rebase }
finally {
  foreach ($f in $local) { node sync/local.mjs restore (Join-Path $keep (Split-Path $f -Leaf)) $f }
  Remove-Item -Recurse -Force $keep
}
Invoke-Git push
Write-Host 'In sync.' -ForegroundColor Green

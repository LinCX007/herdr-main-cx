# One time per computer: make the Herdr home track the shared layout repository.
param(
  [string]$HomeDir = $(if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $env:USERPROFILE '.config\herdr-app' }),
  [string]$Repo = 'https://github.com/LinCX007/herdr-main-cx.git',
  [switch]$SkipApp
)
$ErrorActionPreference = 'Stop'
function Invoke-Git { git @args; if ($LASTEXITCODE) { throw "git $($args -join ' ') failed." } }
if (-not (Test-Path (Join-Path $HomeDir 'mods'))) { throw "$HomeDir is not a Herdr home. Install Herdr and start it once first." }
Set-Location $HomeDir

if (-not (Test-Path .git)) { Invoke-Git init -q }
git rev-parse -q --verify HEAD | Out-Null
if ($LASTEXITCODE -eq 0) { throw "This home already has commits. Use sync\sync.ps1 instead." }
if ((git remote) -contains 'origin') { Invoke-Git remote set-url origin $Repo } else { Invoke-Git remote add origin $Repo }
Invoke-Git fetch -q origin

# Keep a copy of every file the repository is about to overwrite.
$backup = ".backup\sync-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
foreach ($f in (git -c core.quotepath=false ls-tree -r --name-only origin/main)) {
  if (Test-Path -LiteralPath $f) {
    $to = Join-Path $backup $f
    New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
    Copy-Item -LiteralPath $f $to
  }
}
Invoke-Git checkout -q -f -B main origin/main
Invoke-Git branch -q --set-upstream-to=origin/main
Invoke-Git config filter.herdrlocal.clean 'node sync/local.mjs clean %f'
Write-Host "Layout files checked out. Replaced files are in $HomeDir\$backup"
if (-not (git config user.email)) { Write-Warning 'Set git user.name and user.email, or sync.ps1 cannot commit.' }
if ($SkipApp) { return }

# The layout's lower-right block shows the terminal named 'git'.
if (-not ((hc ls --json | ConvertFrom-Json).terminals | Where-Object name -eq 'git')) {
  hc run --keep --bg --no-parent --name git --cwd $env:USERPROFILE | Out-Null
}
herdr-app do layout.switch --name main-cx | Out-Null
Write-Host 'Switched to main-cx.' -ForegroundColor Green

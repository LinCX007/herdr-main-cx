<#
  Install a packed Herdr layout and its mods on this computer (driven by pack.json).

  Purpose      Copies the layout and the personal mods it needs into the Herdr app home, merges
               key bindings and the layout's saved options, and creates the named terminals the
               layout shows.
  Prerequisite Herdr app 0.1.21 or newer, started at least once (so the home folder and the
               shipped mods exist). Windows PowerShell 5.1 or PowerShell 7.
  Manual steps Copy layouts\*, mods\* into <home>; add missing keys from keys.json; copy
               pack.json "settings" to settings.json layouts.<layout>; hc run --keep --name <t>;
               herdr-app do layout.switch --name <layout>

  Parameters   -Target <folder>  Herdr app home (default: $env:HERDR_APP_HOME, else ~\.config\herdr-app)
               -Yes             Skip the confirmation prompts
               -NoTerminal      Do not create the named terminals
               -NoSwitch        Do not switch to the layout at the end (panel sizes are then not applied)
               -KeepMySettings  Keep this computer's zoom, light/dark, font weight and layout options
  Safe         Nothing is deleted. Anything overwritten is first copied to <home>\.backup\<time>\
               (outside mods\ and layouts\, so Herdr does not treat backups as mods or layouts).
#>
[CmdletBinding()]
param(
  [string]$Target,
  [switch]$Yes,
  [switch]$NoTerminal,
  [switch]$NoSwitch,
  [switch]$KeepMySettings
)

$ErrorActionPreference = 'Stop'
$Pack = $PSScriptRoot
$Log = Join-Path $Pack 'install.log'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c; Add-Content -Path $Log -Value ("[{0}] {1}" -f (Get-Date -Format s), $m) }
function Ask($q) { if ($Yes) { return $true }; $a = Read-Host "$q [y/N]"; return ($a -match '^(y|yes)$') }
function WriteJson($obj, $path) {
  # UTF-8 without BOM: Windows PowerShell 5.1's -Encoding UTF8 adds one, which JSON readers reject.
  [IO.File]::WriteAllText($path, (($obj | ConvertTo-Json -Depth 10) + "`n"), (New-Object Text.UTF8Encoding($false)))
}
function Fail($m) { Say "ERROR: $m" Red; exit 1 }

$Man = Get-Content (Join-Path $Pack 'pack.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$LayoutName = $Man.layout
Set-Content -Path $Log -Value "$LayoutName install $Stamp"

if (-not $Target) {
  $Target = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $env:USERPROFILE '.config\herdr-app' }
}
Say "Target Herdr home: $Target" Cyan

# ---- Prerequisites ---------------------------------------------------------
if (-not (Test-Path $Target)) { Fail "Herdr home not found. Start the Herdr app once, then run this again." }
foreach ($d in 'layouts', 'mods') { if (-not (Test-Path (Join-Path $Target $d))) { Fail "'$d' folder missing in the Herdr home. Start the Herdr app once first." } }
if (-not (Get-Command herdr-app -ErrorAction SilentlyContinue)) { Say "WARN: herdr-app is not on PATH; the layout will not be switched or checked automatically." Yellow }

$Shipped = @($Man.shipped)
$missing = $Shipped | Where-Object { -not (Test-Path (Join-Path $Target "mods\$_")) }
if ($missing) { Say ("WARN: shipped mods not found in the target: " + ($missing -join ', ') + ". Update Herdr, start it once, then re-run.") Yellow }

$Layout = Join-Path $Pack "layouts\$LayoutName.json"
$ModDirs = @(); if (Test-Path (Join-Path $Pack 'mods')) { $ModDirs = @(Get-ChildItem (Join-Path $Pack 'mods') -Directory) }
if (-not (Test-Path $Layout)) { Fail "Pack is incomplete (layouts\ or mods\ missing)." }

Say "Will install: layout $LayoutName + $($ModDirs.Count) mods ($(($ModDirs.Name) -join ', '))"
Say "Existing files with the same names are backed up to $Target\.backup\$Stamp\"
if (-not (Ask 'Continue?')) { Say 'Cancelled.' Yellow; exit 2 }

$Backup = Join-Path $Target ".backup\$Stamp"
function Backup($path, $rel) {
  if (Test-Path $path) {
    $dest = Join-Path $Backup $rel
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    Copy-Item $path $dest -Recurse -Force
    Say "  backed up $rel"
  }
}

# ---- Mods ------------------------------------------------------------------
foreach ($m in $ModDirs) {
  $dst = Join-Path $Target "mods\$($m.Name)"
  Backup $dst "mods\$($m.Name)"
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  Copy-Item (Join-Path $m.FullName '*') $dst -Recurse -Force
  Say "  mod $($m.Name)"
}

# ---- Layout ----------------------------------------------------------------
$layoutDst = Join-Path $Target "layouts\$LayoutName.json"
Backup $layoutDst "layouts\$LayoutName.json"
Copy-Item $Layout $layoutDst -Force
Say "  layout $LayoutName.json"

# ---- Keys (never replace a key the person already uses) ---------------------
$keysSrc = Join-Path $Pack 'keys.json'
$keysDst = Join-Path $Target 'keys.json'
if (-not (Test-Path $keysSrc)) { Say '  keys: none in pack' }
elseif (-not (Test-Path $keysDst)) {
  Copy-Item $keysSrc $keysDst
  Say '  keys.json created (none existed)'
} else {
  Backup $keysDst 'keys.json'
  $new = Get-Content $keysSrc -Raw -Encoding UTF8 | ConvertFrom-Json
  $cur = Get-Content $keysDst -Raw -Encoding UTF8 | ConvertFrom-Json
  $added = 0; $kept = @()
  foreach ($sec in $new.PSObject.Properties) {
    if (-not $cur.PSObject.Properties[$sec.Name]) { $cur | Add-Member -NotePropertyName $sec.Name -NotePropertyValue ([pscustomobject]@{}) }
    $dst = $cur.($sec.Name)
    foreach ($k in $sec.Value.PSObject.Properties) {
      $existing = $dst.PSObject.Properties[$k.Name]
      if (-not $existing) { $dst | Add-Member -NotePropertyName $k.Name -NotePropertyValue $k.Value; $added++ }
      elseif ("$($existing.Value)" -ne "$($k.Value)") { $kept += "$($sec.Name) / $($k.Name): yours='$($existing.Value)' pack='$($k.Value)'" }
    }
  }
  WriteJson $cur $keysDst
  Say "  keys.json: $added key(s) added"
  foreach ($c in $kept) { Say "  KEPT YOUR KEY  $c" Yellow }
}

# ---- Settings (look and the layout's saved options) -------------------------------
function SetProp($obj, $name, $value) { $obj | Add-Member -NotePropertyName $name -NotePropertyValue $value -Force }
if ($KeepMySettings) { Say '  settings.json: left alone (-KeepMySettings)' }
else {
  $setDst = Join-Path $Target 'settings.json'
  $set = if (Test-Path $setDst) { Backup $setDst 'settings.json'; Get-Content $setDst -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{} }
  foreach ($p in $Man.look.PSObject.Properties) { SetProp $set $p.Name $p.Value }
  if (-not $set.PSObject.Properties['layouts']) { SetProp $set 'layouts' ([pscustomobject]@{}) }
  SetProp $set.layouts $LayoutName $Man.settings
  WriteJson $set $setDst
  Say "  settings.json: applied $(($Man.look.PSObject.Properties.Name) -join ', ') and the $LayoutName options"
}

# ---- Notes for agents (only if the target has none) ----------------------------
$notes = Join-Path $Pack 'AGENTS.local.md'
if ((Test-Path $notes) -and -not (Test-Path (Join-Path $Target 'AGENTS.local.md'))) {
  Copy-Item $notes $Target
  Say '  AGENTS.local.md copied'
}

# ---- Named terminals the layout shows ------------------------------------------
$terms = @($Man.terminals)
if (-not $NoTerminal -and $terms.Count -gt 0) {
  if (Get-Command hc -ErrorAction SilentlyContinue) {
    try {
      $live = @((& hc ls --json | ConvertFrom-Json).terminals)
      foreach ($t in $terms) {
        if ($live | Where-Object { $_.name -eq $t }) { Say "  terminal '$t' already exists"; continue }
        if (Ask "Create the terminal named '$t' (a kept shell in your home folder)?") {
          & hc run --keep --bg --no-parent --name $t --cwd $env:USERPROFILE | Out-Null
          Say "  terminal '$t' created"
        }
      }
    } catch { Say "WARN: could not create terminals: $_" Yellow }
  } else { Say ('WARN: hc not found; create the terminals yourself: ' + (($terms | ForEach-Object { "hc run --keep --bg --no-parent --name $_" }) -join '; ')) Yellow }
}

# ---- Check and switch ----------------------------------------------------------
if (Get-Command herdr-app -ErrorAction SilentlyContinue) {
  foreach ($m in $ModDirs) {
    # herdr-app writes warnings to stderr; they must not abort the script.
    $ErrorActionPreference = 'Continue'
    $lines = & herdr-app check (Join-Path $Target "mods\$($m.Name)") 2>&1 | ForEach-Object { "$_" }
    $ok = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = 'Stop'
    $res = if ($ok) { 'passed' } else { 'FAILED: ' + (($lines | Select-Object -Last 2) -join ' ') }
    Say "  check $($m.Name): $res" $(if ($ok) { 'Gray' } else { 'Yellow' })
  }
  if (-not $NoSwitch -and (Ask "Switch to the $LayoutName layout now?")) { & herdr-app do layout.switch --name $LayoutName | Out-Null; Say "  switched to $LayoutName"
    # Panel open/closed, sizes and tab, through commands: Herdr owns layouts\.state.
    Start-Sleep -Seconds 2
    foreach ($n in $Man.view.PSObject.Properties) {
      $id = $n.Name; $v = $n.Value
      $calls = @()
      if ($v.PSObject.Properties['hidden']) { $calls += , @($(if ($v.hidden) { 'layout.hide' } else { 'layout.show' }), '--id', $id) }
      if ($v.PSObject.Properties['size']) { foreach ($u in $v.size.PSObject.Properties) { $calls += , @('layout.resize', '--id', $id, "--$($u.Name)", "$($u.Value)") } }
      if ($v.PSObject.Properties['active']) { $calls += , @('layout.select', '--stack', $id, '--child', $v.active) }
      foreach ($c in $calls) {
        $ErrorActionPreference = 'Continue'
        $out = & herdr-app do @c 2>&1 | ForEach-Object { "$_" }
        if ($LASTEXITCODE -ne 0) { Say "  WARN: $($c -join ' '): $($out -join ' ')" Yellow }
        $ErrorActionPreference = 'Stop'
      }
    }
    Say '  panel sizes applied'
  }
}

Say "Done. Backups (if any): $Backup" Green
Say 'If anything looks wrong: ctrl-alt-shift-escape resets to the default layout; restore files from the backup folder.'
exit 0

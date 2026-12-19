<#
  Build, sign and publish a NoteEasy release to GitHub so the in-app updater
  can find it.

  Usage (from the project folder):
    .\scripts\release.ps1 -Version 0.1.3 -Notes "What changed"
    .\scripts\release.ps1 -NoPublish        # build + sign only, don't upload

  Needs: the signing key at %USERPROFILE%\.tauri\noteeasy.key, and the GitHub
  CLI (gh) logged in to the account that owns BrandonS8/NoteEasy.
#>
param(
  [string]$Version,
  [string]$Notes = "",
  [switch]$NoPublish
)

$ErrorActionPreference = "Stop"
$Repo = "BrandonS8/NoteEasy"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$KeyPath = Join-Path $env:USERPROFILE ".tauri\noteeasy.key"
if (-not (Test-Path $KeyPath)) {
  throw "Signing key not found at $KeyPath. Without it, installed copies can't verify updates."
}

$utf8 = New-Object System.Text.UTF8Encoding($false)

# --- Optional version bump (package.json, tauri.conf.json, Cargo.toml) ---
if ($Version) {
  if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.3" }
  foreach ($f in @("package.json", "src-tauri\tauri.conf.json")) {
    $p = Join-Path $Root $f
    $text = [IO.File]::ReadAllText($p)
    $text = [regex]::Replace($text, '("version"\s*:\s*")[^"]+(")', "`${1}$Version`${2}", 1)
    [IO.File]::WriteAllText($p, $text, $utf8)
  }
  $cargo = Join-Path $Root "src-tauri\Cargo.toml"
  $text = [IO.File]::ReadAllText($cargo)
  $text = [regex]::Replace($text, '(?m)^(version\s*=\s*")[^"]+(")', "`${1}$Version`${2}", 1)
  [IO.File]::WriteAllText($cargo, $text, $utf8)
}

$conf = Get-Content (Join-Path $Root "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
$v = $conf.version
$tag = "v$v"
Write-Host "Building NoteEasy $v..." -ForegroundColor Cyan

# --- Build ---
npm run tauri build
if ($LASTEXITCODE -ne 0) { throw "Build failed" }

# Build output lives wherever cargo puts it (src-tauri\.cargo\config.toml
# moves it off the network drive), so ask cargo.
Push-Location (Join-Path $Root "src-tauri")
$targetDir = (cargo metadata --format-version 1 --no-deps | ConvertFrom-Json).target_directory
Pop-Location
$release = Join-Path $targetDir "release"
$bundle = Join-Path $release "bundle"
$setup = Join-Path $bundle "nsis\NoteEasy_${v}_x64-setup.exe"
$sig = "$setup.sig"
$msi = Join-Path $bundle "msi\NoteEasy_${v}_x64_en-US.msi"
if (-not (Test-Path $setup)) { throw "Expected build output missing: $setup" }

# --- Sign for the updater ---
# The key's password is blank. PowerShell can't set an empty environment
# variable, so pass it as "--password=" (otherwise tauri waits at a prompt).
if (Test-Path $sig) { Remove-Item $sig }
node (Join-Path $Root "node_modules\@tauri-apps\cli\tauri.js") signer sign "--private-key-path=$KeyPath" "--password=" $setup
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $sig)) { throw "Signing failed" }

# Portable copy (no installer; it won't auto-update itself)
$outDir = Join-Path $release "upload"
New-Item -ItemType Directory -Force $outDir | Out-Null
$portable = Join-Path $outDir "NoteEasy-$v-portable-x64.exe"
Copy-Item (Join-Path $release "noteeasy.exe") $portable -Force

# --- latest.json: what the in-app updater reads ---
$latest = [ordered]@{
  version   = $v
  notes     = $Notes
  pub_date  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = [ordered]@{
    "windows-x86_64" = [ordered]@{
      signature = ([IO.File]::ReadAllText($sig)).Trim()
      url       = "https://github.com/$Repo/releases/download/$tag/NoteEasy_${v}_x64-setup.exe"
    }
  }
}
$latestPath = Join-Path $outDir "latest.json"
[IO.File]::WriteAllText($latestPath, ($latest | ConvertTo-Json -Depth 5), $utf8)

$assets = @($setup, $sig, $latestPath, $portable)
if (Test-Path $msi) { $assets += $msi }

Write-Host "`nBuilt and signed:" -ForegroundColor Green
$assets | ForEach-Object { Write-Host "  $_" }

if ($NoPublish) {
  Write-Host "`n-NoPublish: not uploading. Run again without it to publish $tag." -ForegroundColor Yellow
  exit 0
}

# --- Publish ---
$notesArg = if ($Notes) { $Notes } else { "NoteEasy $v" }
gh release create $tag @assets --repo $Repo --title "NoteEasy $v" --notes $notesArg
if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
Write-Host "`nPublished $tag. Installed copies will offer the update on next launch." -ForegroundColor Green

param(
    [string]$Tag = ''
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot

function Read-JsonVersion([string]$Path) {
    $text = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
    $json = $text | ConvertFrom-Json
    if ([string]::IsNullOrWhiteSpace($json.version)) {
        throw "missing version in $Path"
    }
    return [string]$json.version
}

$versions = @(
    @{ Name = 'package.json'; Value = Read-JsonVersion (Join-Path $Root 'package.json') },
    @{ Name = 'ui/package.json'; Value = Read-JsonVersion (Join-Path $Root 'ui/package.json') },
    @{ Name = 'tauri.conf.json'; Value = Read-JsonVersion (Join-Path $Root 'apps\desktop\src-tauri\tauri.conf.json') }
)

$cargo = [IO.File]::ReadAllText(
    (Join-Path $Root 'apps\desktop\src-tauri\Cargo.toml'),
    [Text.Encoding]::UTF8
)
if ($cargo -notmatch '(?m)^version\s*=\s*"([^"]+)"') {
    throw 'cannot read version from apps/desktop/src-tauri/Cargo.toml'
}
$versions += @{ Name = 'Cargo.toml'; Value = $Matches[1] }

$lock = [IO.File]::ReadAllText(
    (Join-Path $Root 'apps\desktop\src-tauri\Cargo.lock'),
    [Text.Encoding]::UTF8
)
if ($lock -notmatch '(?ms)^\[\[package\]\]\r?\nname = "zoder-desktop"\r?\nversion = "([^"]+)"') {
    throw 'cannot read version from apps/desktop/src-tauri/Cargo.lock'
}
$versions += @{ Name = 'Cargo.lock'; Value = $Matches[1] }

$distinct = @($versions.Value | Select-Object -Unique)
if ($distinct.Count -ne 1) {
    $detail = ($versions | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ', '
    throw "version mismatch: $detail"
}

$version = $distinct[0]
if ($Tag) {
    $normalized = $Tag.Trim().TrimStart('v', 'V')
    if ($normalized -ne $version) {
        throw "release tag $Tag does not match project version $version"
    }
}

Write-Host "versions consistent: $version"

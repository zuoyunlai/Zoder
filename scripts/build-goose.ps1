param(
    [switch]$SkipBuild,
    [switch]$SkipCopy,
    [string]$Features = 'acp-http,rustls-tls,system-keyring,bundled-mcp,scheduler,tree-sitter,platform-apps,chat-recall,code-mode'
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Tag = 'v1.62.0'
$Clone = Join-Path $Root '.build\goose'
$PatchDir = Join-Path $Root 'patches\goose'
$Target = Join-Path $Root 'apps\desktop\src-tauri\binaries\zoder-engine-x86_64-pc-windows-msvc.exe'

$Cargo = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
if (-not (Test-Path $Cargo)) {
    $Cargo = 'cargo'
}

if (-not (Test-Path (Join-Path $Clone '.git'))) {
    New-Item -ItemType Directory -Force (Split-Path $Clone) | Out-Null
    git clone --depth 1 --branch $Tag https://github.com/aaif-goose/goose $Clone
    if ($LASTEXITCODE -ne 0) { throw "git clone failed" }
}

$tagRef = git -C $Clone rev-parse -q --verify "refs/tags/$Tag" 2>$null
if (-not $tagRef) {
    git -C $Clone fetch --depth 1 origin "refs/tags/${Tag}:refs/tags/${Tag}"
    if ($LASTEXITCODE -ne 0) { throw "git fetch $Tag failed" }
}

git -C $Clone reset --hard $Tag
if ($LASTEXITCODE -ne 0) { throw "git reset failed" }

git -C $Clone clean -fd
if ($LASTEXITCODE -ne 0) { throw "git clean failed" }

if (Test-Path $PatchDir) {
    Get-ChildItem $PatchDir -Filter '*.patch' | Sort-Object Name | ForEach-Object {
        Write-Host "Applying $($_.Name)"
        git -C $Clone apply --check $_.FullName
        if ($LASTEXITCODE -ne 0) { throw "patch check failed: $($_.Name)" }
        git -C $Clone apply $_.FullName
        if ($LASTEXITCODE -ne 0) { throw "patch apply failed: $($_.Name)" }
    }
}

if (-not $SkipBuild) {
    $env:RUSTUP_TOOLCHAIN = 'stable'
    $env:CARGO_HTTP_PROXY = ''
    $env:CARGO_NET_GIT_FETCH_WITH_CLI = 'true'
    # aws-lc-sys wants NASM on Windows; use its prebuilt assembly objects instead.
    $env:AWS_LC_SYS_PREBUILT_NASM = '1'

    & $Cargo build --release -p goose-cli --bin goose --no-default-features --features $Features --manifest-path (Join-Path $Clone 'Cargo.toml')
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
}

if (-not $SkipCopy) {
    $built = Join-Path $Clone 'target\release\goose.exe'
    if (-not (Test-Path $built)) { throw "built binary missing: $built" }

    $targetDir = Split-Path $Target
    New-Item -ItemType Directory -Force $targetDir | Out-Null

    $temp = "$Target.tmp"
    Copy-Item $built $temp -Force
    Move-Item $temp $Target -Force

    & $Target --version
    if ($LASTEXITCODE -ne 0) { throw "sidecar version check failed" }
}

Write-Host "goose fork ready"

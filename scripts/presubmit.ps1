param(
    [switch]$SkipE2e,
    [switch]$SkipPatchCompat,
    [string]$GooseRepoUrl = ''
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Cargo = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
if (-not (Test-Path -LiteralPath $Cargo)) { $Cargo = 'cargo' }

function Step([string]$Name, [scriptblock]$Body) {
    Write-Host "== $Name" -ForegroundColor Cyan
    & $Body
    if ($LASTEXITCODE -ne 0) {
        throw "$Name failed"
    }
}

$running = Get-Process zoder-desktop, zoder-engine -ErrorAction SilentlyContinue
if ($running) {
    throw 'Close Zoder (zoder-desktop / zoder-engine) before running presubmit: the Rust tests copy the sidecar and need the binaries unlocked.'
}

$env:AWS_LC_SYS_PREBUILT_NASM = '1'
$env:CARGO_HTTP_PROXY = ''
# Rust tests start local mock servers; keep them off the Windows system proxy.
$env:NO_PROXY = '127.0.0.1,localhost,::1'
$env:no_proxy = $env:NO_PROXY

Step 'version consistency' { & powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-versions.ps1 }
Step 'redaction parity' {
    & powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-redaction-parity.ps1
}
Step 'engine settings' { & node scripts/check-engine-settings.mjs }
Step 'engine settings tests' { & node --test scripts/check-engine-settings.test.mjs }
Step 'spec quality' { & node scripts/check-specs.mjs }
Step 'spec quality tests' { & node --test scripts/check-specs.test.mjs }
Step 'spec analysis' { & node scripts/analyze-specs.mjs --strict }
Step 'spec analysis tests' { & node --test scripts/analyze-specs.test.mjs }
Step 'model-visible surface' { & node scripts/check-model-surface.mjs --strict }
Step 'model-visible surface tests' { & node --test scripts/check-model-surface.test.mjs }
Step 'capabilities tests' { & node --test scripts/check-capabilities.test.mjs }
Step 'capabilities drift' { & node scripts/check-capabilities.mjs }
Step 'behavior copy eval tests' { & node --test scripts/behavior-copy-eval.test.mjs }
Step 'session recovery tests' { & node --test scripts/recover-sessions-db-pages.test.mjs }
Step 'zoderctl events tests' { & node --test scripts/zoderctl-events.test.mjs }
Step 'release workflow tests' { & node --test scripts/release-workflow.test.mjs }
Step 'patch weight gate' {
    & powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-patch-weight.ps1 -FailOnRegression
}
Step 'backend contract' { & node scripts/check-backend-contract.mjs }
Step 'rustfmt' { & $Cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check }
Step 'clippy' {
    & $Cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
}
Step 'rust tests' {
    & $Cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
}
Step 'ui build' { & npm --prefix ui run build }
Step 'ui unit tests' { & npm --prefix ui test -- --run }
if (-not $SkipE2e) {
    Step 'ui e2e' { & npm --prefix ui run test:e2e }
}
if (-not $SkipPatchCompat) {
    Step 'patch compatibility' {
        $compatArgs = @('-Pinned')
        # -GooseRepoUrl lets local runs clone the pinned tag from an existing
        # goose checkout instead of re-downloading from GitHub.
        if ($GooseRepoUrl) { $compatArgs += @('-RepoUrl', $GooseRepoUrl) }
        & powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-patch-compat.ps1 @compatArgs
    }
}

Write-Host 'presubmit passed' -ForegroundColor Green

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$AppDir = Join-Path $Root 'apps\desktop\src-tauri'
$Sidecar = Join-Path $AppDir 'binaries\zoder-engine-x86_64-pc-windows-msvc.exe'

if (-not (Test-Path $Sidecar)) {
    throw "goose sidecar missing; run scripts/build-goose.ps1 first"
}

$running = Get-Process zoder-desktop,zoder-engine -ErrorAction SilentlyContinue
if ($running) {
    $names = ($running | Select-Object -ExpandProperty ProcessName -Unique) -join ' / '
    throw "Zoder is running ($names); exit it before building so the release binaries can be replaced"
}

$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:RUSTUP_TOOLCHAIN = 'stable'
$env:CARGO_HTTP_PROXY = ''
$env:CARGO_NET_GIT_FETCH_WITH_CLI = 'true'

$Temp = Join-Path $Root '.build\tmp'
New-Item -ItemType Directory -Force $Temp | Out-Null
$env:TEMP = $Temp
$env:TMP = $Temp

npm --prefix (Join-Path $Root 'ui') run build
if ($LASTEXITCODE -ne 0) { throw "frontend build failed" }

Push-Location $AppDir
try {
    $tauriArgs = @('build', '--config', 'tauri.conf.json')
    $signing = @{}
    if ($env:ZODER_WINDOWS_CERT_THUMBPRINT) {
        $signing.certificateThumbprint = $env:ZODER_WINDOWS_CERT_THUMBPRINT
        if ($env:ZODER_WINDOWS_TIMESTAMP_URL) {
            $signing.timestampUrl = $env:ZODER_WINDOWS_TIMESTAMP_URL
        }
    }
    if ($env:ZODER_WINDOWS_SIGN_COMMAND) {
        $signing.signCommand = $env:ZODER_WINDOWS_SIGN_COMMAND
    }
    if ($signing.Count -gt 0) {
        $configPath = Join-Path $Temp 'signing.json'
        @{ bundle = @{ windows = $signing } } |
            ConvertTo-Json -Depth 6 |
            Set-Content -LiteralPath $configPath -Encoding utf8
        $tauriArgs += @('--config', $configPath)
    }
    npx --yes @tauri-apps/cli@2.13.0 @tauriArgs
    if ($LASTEXITCODE -ne 0) { throw "tauri build failed" }
}
finally {
    Pop-Location
}

Write-Host "installer: $(Join-Path $AppDir 'target\release\bundle\nsis')"

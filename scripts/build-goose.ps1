param(
    [switch]$SkipBuild,
    [switch]$SkipCopy,
    [int]$LockTimeoutMinutes = 120,
    [string]$Features = 'acp-http,rustls-tls,system-keyring,bundled-mcp,scheduler,tree-sitter,platform-apps,chat-recall,code-mode'
)

$ErrorActionPreference = 'Stop'

if ($SkipBuild -and -not $SkipCopy) {
    throw "-SkipBuild cannot install a sidecar; pass -SkipCopy or run a full build"
}

$Root = Split-Path -Parent $PSScriptRoot
$Tag = 'v1.63.0'
# Pin the upstream commit; the tag is documentation and is cross-checked below.
$Commit = 'b36eb94b2627949b741a07834646bb6b41717061'
$Clone = Join-Path $Root '.build\goose'
$PatchDir = Join-Path $Root 'patches\goose'
$Target = Join-Path $Root 'apps\desktop\src-tauri\binaries\zoder-engine-x86_64-pc-windows-msvc.exe'

$Cargo = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
if (-not (Test-Path -LiteralPath $Cargo)) {
    $Cargo = 'cargo'
}

# Serialize builds: the clone is reset in place, so two runs must not overlap.
$LockPath = Join-Path $Root '.build\goose.lock'
[IO.Directory]::CreateDirectory((Split-Path -Parent $LockPath)) | Out-Null
$lock = $null
$deadline = [DateTime]::UtcNow.AddMinutes($LockTimeoutMinutes)
while ($null -eq $lock) {
    try {
        $lock = [IO.File]::Open(
            $LockPath,
            [IO.FileMode]::OpenOrCreate,
            [IO.FileAccess]::ReadWrite,
            [IO.FileShare]::None
        )
    } catch [System.IO.IOException] {
        if ([DateTime]::UtcNow -ge $deadline) {
            throw "another build-goose run holds $LockPath; close it or wait and retry"
        }
        Write-Host "waiting for another build-goose run to finish..."
        Start-Sleep -Seconds 2
    }
}

try {
    if (-not (Test-Path -LiteralPath (Join-Path $Clone '.git'))) {
        # rust-cache may restore target/ without .git; clone refuses a
        # non-empty destination, so initialize the repository in place.
        [IO.Directory]::CreateDirectory($Clone) | Out-Null
        git -C $Clone init
        if ($LASTEXITCODE -ne 0) { throw "git init failed" }
        git -C $Clone remote add origin https://github.com/aaif-goose/goose
        if ($LASTEXITCODE -ne 0) { throw "git remote failed" }
    }

    $tagRef = git -C $Clone rev-parse -q --verify "refs/tags/$Tag" 2>$null
    if (-not $tagRef) {
        git -C $Clone fetch --depth 1 origin "refs/tags/${Tag}:refs/tags/${Tag}"
        if ($LASTEXITCODE -ne 0) { throw "git fetch $Tag failed" }
    }

    # A moved or re-pointed tag must fail loudly instead of silently changing the build.
    $tagCommit = "$(git -C $Clone rev-parse -q --verify "refs/tags/$Tag^{commit}")".Trim()
    if ($LASTEXITCODE -ne 0 -or $tagCommit -ne $Commit) {
        $found = if ($tagCommit) { $tagCommit } else { 'nothing' }
        throw "upstream tag $Tag resolves to $found, expected pinned commit $Commit; refusing to build"
    }

    git -C $Clone reset --hard $Commit
    if ($LASTEXITCODE -ne 0) { throw "git reset $Commit failed" }

    $head = "$(git -C $Clone rev-parse HEAD)".Trim()
    if ($LASTEXITCODE -ne 0 -or $head -ne $Commit) {
        throw "goose checkout is at '$head', expected pinned commit $Commit"
    }

    git -C $Clone clean -fd
    if ($LASTEXITCODE -ne 0) { throw "git clean failed" }

    $applied = @()
    if (Test-Path -LiteralPath $PatchDir) {
        Get-ChildItem -LiteralPath $PatchDir -Filter '*.patch' | Sort-Object Name | ForEach-Object {
            $patch = $_.FullName
            $patchName = $_.Name
            Write-Host "Applying $patchName"
            try {
                git -C $Clone apply --check -- $patch
                if ($LASTEXITCODE -ne 0) { throw "check failed" }
                git -C $Clone apply -- $patch
                if ($LASTEXITCODE -ne 0) { throw "apply failed" }
            } catch {
                $prefix = if ($applied.Count -gt 0) {
                    " after applying: $($applied -join ', ')"
                } else {
                    ' before any patch was applied'
                }
                throw "patch $patchName failed${prefix}: $($_.Exception.Message)"
            }
            $applied += $patchName
        }
    }

    if (-not $SkipBuild) {
        $env:RUSTUP_TOOLCHAIN = 'stable'
        $env:CARGO_HTTP_PROXY = ''
        $env:CARGO_NET_GIT_FETCH_WITH_CLI = 'true'
        # aws-lc-sys wants NASM on Windows; use its prebuilt assembly objects instead.
        $env:AWS_LC_SYS_PREBUILT_NASM = '1'

        & $Cargo build --profile lean -p goose-cli --bin goose --no-default-features --features $Features --manifest-path (Join-Path $Clone 'Cargo.toml')
        if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
    }

    if (-not $SkipCopy) {
        $built = Join-Path $Clone 'target\lean\goose.exe'
        if (-not (Test-Path -LiteralPath $built)) { throw "built binary missing: $built" }

        $targetDir = Split-Path -Parent $Target
        [IO.Directory]::CreateDirectory($targetDir) | Out-Null

        $temp = "$Target.$PID.tmp.exe"
        try {
            Copy-Item -LiteralPath $built -Destination $temp -Force
            & $temp --version
            if ($LASTEXITCODE -ne 0) { throw "sidecar version check failed before install" }
            try {
                Move-Item -LiteralPath $temp -Destination $Target -Force
            } catch {
                throw "failed to replace the sidecar; close Zoder and retry: $($_.Exception.Message)"
            }
        } finally {
            if (Test-Path -LiteralPath $temp) {
                Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
            }
        }

        & $Target --version
        if ($LASTEXITCODE -ne 0) { throw "sidecar version check failed" }
    }

    Write-Host "goose fork ready"
}
finally {
    if ($null -ne $lock) {
        $lock.Dispose()
    }
    Remove-Item -LiteralPath $LockPath -Force -ErrorAction SilentlyContinue
}

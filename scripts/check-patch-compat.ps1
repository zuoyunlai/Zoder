<#
.SYNOPSIS
    Check that patches/goose/*.patch still apply cleanly to a goose release tag.

.DESCRIPTION
    Resolves the latest semver tag (or uses -Tag), clones that tag into
    .build/patch-compat, then runs `git apply --check` for every patch in
    filename order. Exits 1 when any patch fails, so it can gate CI.

.PARAMETER Tag
    goose tag to test, e.g. v1.62.0. Defaults to the latest semver tag.

.PARAMETER RepoUrl
    goose repository URL or a local clone path.

.PARAMETER PatchDir
    Patch directory. Defaults to patches/goose.

.PARAMETER WorkDir
    Scratch directory. Defaults to .build/patch-compat.

.PARAMETER Pinned
    Read the tag pinned in scripts/build-goose.ps1 instead of using the latest.

.PARAMETER All
    Keep checking later patches after the first failure. A later patch may
    fail only because an earlier one was skipped.

.PARAMETER Keep
    Keep the cloned tree for inspection.

.EXAMPLE
    powershell -File scripts/check-patch-compat.ps1

.EXAMPLE
    powershell -File scripts/check-patch-compat.ps1 -Tag v1.62.0 -Keep
#>
param(
    [string]$Tag = '',
    [string]$RepoUrl = 'https://github.com/aaif-goose/goose',
    [string]$PatchDir = '',
    [string]$WorkDir = '',
    [switch]$Pinned,
    [switch]$All,
    [switch]$Keep
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
if (-not $PatchDir) { $PatchDir = Join-Path $Root 'patches\goose' }
if (-not $WorkDir) { $WorkDir = Join-Path $Root '.build\patch-compat' }

function Get-LatestTag {
    param([string]$Url)

    $r = Invoke-Git @('ls-remote', '--tags', '--refs', $Url)
    if ($r.Code -ne 0) {
        throw "git ls-remote failed for ${Url}: $(Get-ErrorLines $r.Output)"
    }
    $lines = $r.Output

    $tags = @()
    foreach ($line in $lines) {
        if ("$line" -match 'refs/tags/(v\d+\.\d+\.\d+)$') {
            $tags += $matches[1]
        }
    }
    if ($tags.Count -eq 0) {
        throw "no semver tags found in $Url"
    }
    return ($tags | Sort-Object { [version]($_.Substring(1)) } | Select-Object -Last 1)
}

function Get-ErrorLines {
    param($Output, [int]$Limit = 12)

    $text = ($Output | Out-String).Trim()
    if (-not $text) { return '(no output)' }
    $lines = $text -split "`r?`n"
    if ($lines.Count -le $Limit) { return $text }
    return (($lines | Select-Object -First $Limit) -join [Environment]::NewLine) + "`n..."
}

function Invoke-Git {
    param([string[]]$Arguments)

    # PowerShell 5.1 turns redirected native stderr into a terminating error
    # under ErrorActionPreference=Stop; run git with Continue and use the exit code.
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & git @Arguments 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    return [pscustomobject]@{ Code = $code; Output = $output }
}

try {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        throw 'git not found in PATH'
    }
    if (-not (Test-Path $PatchDir)) {
        throw "patch directory not found: $PatchDir"
    }

    if ($Pinned) {
        if ($Tag) { throw 'use either -Pinned or -Tag, not both' }
        $buildScript = Join-Path $Root 'scripts\build-goose.ps1'
        $buildText = Get-Content -Raw -LiteralPath $buildScript
        if ($buildText -notmatch '(?m)^\s*\$Tag\s*=\s*''([^'']+)''') {
            throw "could not read the pinned tag from $buildScript"
        }
        $Tag = $Matches[1]
        Write-Host "pinned goose tag: $Tag"
    } elseif (-not $Tag) {
        $Tag = Get-LatestTag $RepoUrl
        Write-Host "latest goose tag: $Tag"
    } elseif ($Tag -match '^\d') {
        $Tag = "v$Tag"
    }

    if ($Tag -notmatch '^v\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$') {
        throw "invalid tag '$Tag' (expected vX.Y.Z)"
    }

    $probe = Invoke-Git @('ls-remote', '--tags', '--refs', $RepoUrl, "refs/tags/$Tag")
    if ($probe.Code -ne 0) {
        throw "git ls-remote failed for ${RepoUrl}: $(Get-ErrorLines $probe.Output)"
    }
    if (-not ($probe.Output | Out-String).Trim()) {
        throw "tag $Tag not found in $RepoUrl"
    }

    $patches = @(Get-ChildItem -Path $PatchDir -Filter '*.patch' | Sort-Object Name)
    if ($patches.Count -eq 0) {
        throw "no .patch files in $PatchDir"
    }

    New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
    $dest = Join-Path $WorkDir ("source-" + $Tag)
    if (Test-Path $dest) {
        Remove-Item -Recurse -Force $dest
    }

    Write-Host "cloning $Tag into $dest"
    $clone = Invoke-Git @(
        '-c', 'core.autocrlf=false', '-c', 'core.eol=lf',
        'clone', '--quiet', '--depth', '1', '--branch', $Tag, '--single-branch',
        $RepoUrl, $dest
    )
    if ($clone.Code -ne 0) {
        throw "git clone $Tag failed: $(Get-ErrorLines $clone.Output)"
    }

    $results = @()
    $normalizedDir = Join-Path $WorkDir 'normalized'
    New-Item -ItemType Directory -Force -Path $normalizedDir | Out-Null
    foreach ($patch in $patches) {
        # Patches generated with PowerShell's `>` redirection carry CRLF, while
        # a clean checkout is LF. Normalize the patch, not the target tree.
        $normalized = Join-Path $normalizedDir $patch.Name
        $text = [System.IO.File]::ReadAllText($patch.FullName)
        $text = $text -replace "`r`n", "`n" -replace "`r", "`n"
        [System.IO.File]::WriteAllText($normalized, $text, (New-Object System.Text.UTF8Encoding($false)))

        $check = Invoke-Git @('-C', $dest, 'apply', '--check', $normalized)
        if ($check.Code -ne 0) {
            $errorText = Get-ErrorLines $check.Output
            $results += [pscustomobject]@{ patch = $patch.Name; status = 'fail'; error = $errorText }
            Write-Host ("[FAIL] {0}" -f $patch.Name) -ForegroundColor Red
            Write-Host $errorText -ForegroundColor DarkGray
            if (-not $All) { break }
            continue
        }

        $apply = Invoke-Git @('-C', $dest, 'apply', $normalized)
        if ($apply.Code -ne 0) {
            $errorText = Get-ErrorLines $apply.Output
            $results += [pscustomobject]@{ patch = $patch.Name; status = 'fail'; error = $errorText }
            Write-Host ("[FAIL] {0}" -f $patch.Name) -ForegroundColor Red
            Write-Host $errorText -ForegroundColor DarkGray
            if (-not $All) { break }
            continue
        }

        $results += [pscustomobject]@{ patch = $patch.Name; status = 'ok'; error = '' }
        Write-Host ("[ OK ] {0}" -f $patch.Name) -ForegroundColor Green
    }

    $ok = @($results | Where-Object { $_.status -eq 'ok' }).Count
    $failed = @($results | Where-Object { $_.status -eq 'fail' }).Count
    $skipped = $patches.Count - $results.Count

    $report = [pscustomobject]@{
        generatedAt = (Get-Date).ToUniversalTime().ToString('o')
        repo        = $RepoUrl
        tag         = $Tag
        patchCount  = $patches.Count
        ok          = $ok
        failed      = $failed
        skipped     = $skipped
        failures    = @($results | Where-Object { $_.status -eq 'fail' } | ForEach-Object {
                [pscustomobject]@{ patch = $_.patch; error = $_.error }
            })
    }

    $jsonPath = Join-Path $WorkDir ("report-" + $Tag + ".json")
    $json = $report | ConvertTo-Json -Depth 6
    [System.IO.File]::WriteAllText($jsonPath, $json, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "report: $jsonPath"

    if ($env:GITHUB_STEP_SUMMARY) {
        $summary = @(
            "## goose patch compatibility: $Tag",
            '',
            "ok: $ok / $($patches.Count), failed: $failed, skipped: $skipped",
            '',
            '| patch | status |',
            '|---|---|'
        )
        foreach ($r in $results) {
            $summary += "| $($r.patch) | $($r.status) |"
        }
        if ($failed -gt 0) {
            $summary += '', '### failures'
            foreach ($f in $report.failures) {
                $summary += "#### $($f.patch)", '```', $f.error, '```'
            }
        }
        Add-Content -Path $env:GITHUB_STEP_SUMMARY -Value ($summary -join "`n") -Encoding UTF8
    }

    Write-Host ("summary: ok={0} failed={1} skipped={2} (tag {3})" -f $ok, $failed, $skipped, $Tag)
    if ($failed -gt 0) {
        if (-not $Keep) {
            Write-Host "rerun with -Keep to inspect the tree at $dest"
            Remove-Item -Recurse -Force $dest
        }
        exit 1
    }

    if ($Keep) {
        Write-Host "clone kept at $dest"
    } else {
        Remove-Item -Recurse -Force $dest
    }
    exit 0
} catch {
    Write-Host ("[ERROR] {0}" -f $_.Exception.Message) -ForegroundColor Red
    exit 1
}

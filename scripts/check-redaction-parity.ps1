$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot

$rustPath = Join-Path $Root 'apps\desktop\src-tauri\src\redaction.rs'
$uiPath = Join-Path $Root 'ui\src\redaction.ts'
$patchPath = Get-ChildItem (Join-Path $Root 'patches\goose') `
    -Filter '*-redact-token-patterns.patch' |
    Select-Object -First 1
if (-not $patchPath) {
    throw 'cannot find the redaction patch in patches/goose'
}

$rust = [IO.File]::ReadAllText($rustPath, [Text.Encoding]::UTF8)
$rustPatterns = [regex]::Matches($rust, '(?m)^\s*r"([^"]+)",\s*$') |
    ForEach-Object { $_.Groups[1].Value } |
    Sort-Object -Unique
$ui = [IO.File]::ReadAllText($uiPath, [Text.Encoding]::UTF8)
$uiPatterns = [regex]::Matches($ui, '(?m)^\s*/(.+)/g,\s*$') |
    ForEach-Object { $_.Groups[1].Value } |
    Sort-Object -Unique

if ($rustPatterns.Count -eq 0 -or $uiPatterns.Count -eq 0) {
    throw 'could not extract redaction patterns from the sources'
}
if (($rustPatterns -join "`n") -ne ($uiPatterns -join "`n")) {
    throw "desktop and UI redaction patterns differ:`nrust:`n$($rustPatterns -join "`n")`nui:`n$($uiPatterns -join "`n")"
}

$patch = [IO.File]::ReadAllText($patchPath.FullName, [Text.Encoding]::UTF8)
$missing = @($rustPatterns | Where-Object { -not $patch.Contains($_) })
if ($missing.Count -gt 0) {
    throw "sidecar redaction patch is missing patterns: $($missing -join ', ')"
}

Write-Host "redaction patterns consistent: $($rustPatterns.Count)"

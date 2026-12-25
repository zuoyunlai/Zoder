<#
.SYNOPSIS
    Report goose patch footprint and internal-layer contacts without modifying files.

.DESCRIPTION
    Read-only accounting for patches/goose/*.patch. Counts diff hunks (+/- lines)
    and flags patches that touch crates/oi-kit-* or goose state_machine sources.
    By default the script only reports and exits 0. Use -FailOnRegression to gate
    growth against scripts/patch-weight-baseline.json, or -MaxPatches / -MaxAdded
    to enforce explicit ceilings.

.PARAMETER PatchDir
    Directory containing *.patch. Defaults to patches/goose.

.PARAMETER BaselinePath
    JSON baseline. Defaults to scripts/patch-weight-baseline.json.

.PARAMETER Json
    Print one machine-readable JSON object instead of text.

.PARAMETER Markdown
    Print a Markdown table of every patch (summary still goes to stderr).

.PARAMETER FailOnRegression
    Exit 1 when totals exceed baseline or a new internal-layer patch appears.

.PARAMETER MaxPatches
    Optional maximum patch count; 0 disables the ceiling.

.PARAMETER MaxAdded
    Optional maximum added-line count; 0 disables the ceiling.

.EXAMPLE
    powershell -File scripts/check-patch-weight.ps1

.EXAMPLE
    powershell -File scripts/check-patch-weight.ps1 -FailOnRegression
#>
param(
    [string]$PatchDir = '',
    [string]$BaselinePath = '',
    [switch]$Json,
    [switch]$Markdown,
    [switch]$FailOnRegression,
    [int]$MaxPatches = 0,
    [int]$MaxAdded = 0
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
if (-not $PatchDir) { $PatchDir = Join-Path $Root 'patches\goose' }
if (-not $BaselinePath) { $BaselinePath = Join-Path $Root 'scripts\patch-weight-baseline.json' }

function Measure-PatchFile {
    param([System.IO.FileInfo]$PatchFile)

    $paths = New-Object System.Collections.Generic.List[string]
    $inHunk = $false
    $added = 0
    $removed = 0

    foreach ($line in [System.IO.File]::ReadAllLines($PatchFile.FullName)) {
        if ($line -match '^diff --git a/(.+?) b/') {
            $paths.Add($Matches[1])
            $inHunk = $false
            continue
        }
        # A few early patches use a plain unified diff without a diff --git header.
        if (-not $inHunk -and $line -match '^--- a/(.+)$') {
            $paths.Add($Matches[1])
            continue
        }
        if ($line -match '^@@ ') {
            $inHunk = $true
            continue
        }
        if (-not $inHunk) { continue }
        if ($line.StartsWith('+')) {
            $added++
        } elseif ($line.StartsWith('-')) {
            $removed++
        }
    }

    $uniquePaths = @($paths | Sort-Object -Unique)
    $oiKit = @($uniquePaths | Where-Object { $_ -like 'crates/oi-kit-*' }).Count -gt 0
    $stateMachine = @($uniquePaths | Where-Object { $_ -like 'crates/goose/src/agents/state_machine*' }).Count -gt 0
    $layer = if ($oiKit -and $stateMachine) {
        'oi-kit + state_machine'
    } elseif ($oiKit) {
        'oi-kit internal'
    } elseif ($stateMachine) {
        'goose state_machine internal'
    } else {
        'other adapter surface'
    }

    return [pscustomobject]@{
        file = $PatchFile.Name
        added = $added
        removed = $removed
        oiKit = $oiKit
        stateMachine = $stateMachine
        internal = ($oiKit -or $stateMachine)
        layer = $layer
    }
}

if (-not (Test-Path -LiteralPath $PatchDir)) {
    throw "patch directory not found: $PatchDir"
}

$patchFiles = @(Get-ChildItem -LiteralPath $PatchDir -Filter '*.patch' -File | Sort-Object Name)
if ($patchFiles.Count -eq 0) {
    throw "no .patch files in $PatchDir"
}

$rows = @($patchFiles | ForEach-Object { Measure-PatchFile -PatchFile $_ })

# Capability ledger (backend-contract FR-006/FR-007): every patch must map to
# a manifest capability ID or a maintenance category, and only capability
# patches count toward the private in-process budget.
$capabilityMapPath = Join-Path $PatchDir 'capability-map.json'
$capabilityErrors = New-Object System.Collections.Generic.List[string]
$capabilityMap = $null
if (Test-Path -LiteralPath $capabilityMapPath) {
    $capabilityMap = [System.IO.File]::ReadAllText($capabilityMapPath) | ConvertFrom-Json
} else {
    $capabilityErrors.Add("capability map missing: $capabilityMapPath")
}
$maintenanceCategories = @('test-format', 'upstream-candidate', 'bridge-candidate')
$upstreamStatusValues = @('not-submitted', 'submitted', 'accepted', 'merged')
$knownCapabilities = @()
$repoRoot = Split-Path -Parent (Split-Path -Parent $PatchDir)
$manifestPath = Join-Path $repoRoot 'ui\src\backendContract.json'
$manifest = $null
if (Test-Path -LiteralPath $manifestPath) {
    $manifest = [System.IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
    $knownCapabilities = @($manifest.deepCapabilities | ForEach-Object { $_.id })
    if ($capabilityMap -and $capabilityMap.contractVersion -ne $manifest.contractVersion) {
        $capabilityErrors.Add("capability map contractVersion '$($capabilityMap.contractVersion)' != manifest '$($manifest.contractVersion)'")
    }
} else {
    $capabilityErrors.Add("backend contract manifest missing: $manifestPath")
}
foreach ($row in $rows) {
    $entry = $null
    if ($capabilityMap -and $capabilityMap.patches) {
        $prop = $capabilityMap.patches.PSObject.Properties[$row.file]
        if ($prop) { $entry = $prop.Value }
    }
    if (-not $entry) {
        $capabilityErrors.Add("unmapped patch: $($row.file)")
        $row | Add-Member -NotePropertyName capabilityId -NotePropertyValue $null -Force
        $row | Add-Member -NotePropertyName maintenance -NotePropertyValue 'unmapped' -Force
        $row | Add-Member -NotePropertyName upstreamStatus -NotePropertyValue $null -Force
        continue
    }
    $capabilityId = if ($entry.capabilityId) { [string]$entry.capabilityId } else { $null }
    $maintenance = if ($entry.maintenance) { [string]$entry.maintenance } else { $null }
    $upstreamStatus = if ($entry.upstreamStatus) { [string]$entry.upstreamStatus } else { $null }
    if ($capabilityId -and $maintenance) {
        $capabilityErrors.Add("patch has both capabilityId and maintenance: $($row.file)")
    } elseif (-not $capabilityId -and -not $maintenance) {
        $capabilityErrors.Add("patch has neither capabilityId nor maintenance: $($row.file)")
    }
    if ($capabilityId -and ($knownCapabilities -notcontains $capabilityId)) {
        $capabilityErrors.Add("patch $($row.file) references unknown capabilityId: $capabilityId")
    }
    if ($maintenance -and ($maintenanceCategories -notcontains $maintenance)) {
        $capabilityErrors.Add("patch $($row.file) has unknown maintenance category: $maintenance")
    }
    if ($upstreamStatus -and ($upstreamStatusValues -notcontains $upstreamStatus)) {
        $capabilityErrors.Add("patch $($row.file) has unknown upstreamStatus: $upstreamStatus")
    }
    $row | Add-Member -NotePropertyName capabilityId -NotePropertyValue $capabilityId -Force
    $row | Add-Member -NotePropertyName maintenance -NotePropertyValue $maintenance -Force
    $row | Add-Member -NotePropertyName upstreamStatus -NotePropertyValue $upstreamStatus -Force
}
$privateRows = @($rows | Where-Object { $_.capabilityId })
$privateAdded = [int](($privateRows | Measure-Object -Property added -Sum).Sum)
$privateRemoved = [int](($privateRows | Measure-Object -Property removed -Sum).Sum)
$maintenanceBreakdown = [ordered]@{}
foreach ($category in $maintenanceCategories) {
    $matched = @($rows | Where-Object { $_.maintenance -eq $category })
    $maintenanceBreakdown[$category] = [ordered]@{
        patches = $matched.Count
        added = [int](($matched | Measure-Object -Property added -Sum).Sum)
        removed = [int](($matched | Measure-Object -Property removed -Sum).Sum)
    }
}
$addedTotal = [int](($rows | Measure-Object -Property added -Sum).Sum)
$removedTotal = [int](($rows | Measure-Object -Property removed -Sum).Sum)
$oiKitCount = @($rows | Where-Object { $_.oiKit }).Count
$stateMachineCount = @($rows | Where-Object { $_.stateMachine }).Count
$bothCount = @($rows | Where-Object { $_.oiKit -and $_.stateMachine }).Count
$internalCount = @($rows | Where-Object { $_.internal }).Count
$internalPercent = [math]::Round(($internalCount / $rows.Count * 100), 1)
$topRows = @($rows | Sort-Object -Property @{ Expression = 'added'; Descending = $true }, @{ Expression = 'file'; Descending = $false } | Select-Object -First 5)
$top5Added = [int](($topRows | Measure-Object -Property added -Sum).Sum)
$top5Share = if ($addedTotal -gt 0) { [math]::Round(($top5Added / $addedTotal * 100), 1) } else { 0 }

$baseline = $null
$comparison = $null
$newInternal = @()
if (Test-Path -LiteralPath $BaselinePath) {
    $baseline = [System.IO.File]::ReadAllText($BaselinePath) | ConvertFrom-Json
    $baselineInternal = @($baseline.internalPatchFiles)
    $newInternal = @($rows | Where-Object { $_.internal -and ($baselineInternal -notcontains $_.file) } | ForEach-Object { $_.file })
    $baselinePrivatePatches = if ($null -ne $baseline.privateInProcessPatches) { [int]$baseline.privateInProcessPatches } else { [int]$baseline.patches }
    $baselinePrivateAdded = if ($null -ne $baseline.privateInProcessAdded) { [int]$baseline.privateInProcessAdded } else { [int]$baseline.added }
    $comparison = [ordered]@{
        baselineDate = $baseline.date
        patchesDelta = $rows.Count - [int]$baseline.patches
        addedDelta = $addedTotal - [int]$baseline.added
        removedDelta = $removedTotal - [int]$baseline.removed
        privateInProcessPatchesDelta = $privateRows.Count - $baselinePrivatePatches
        privateInProcessAddedDelta = $privateAdded - $baselinePrivateAdded
        oiKitDelta = $oiKitCount - [int]$baseline.oiKitPatches
        stateMachineDelta = $stateMachineCount - [int]$baseline.stateMachinePatches
        internalUnionDelta = $internalCount - [int]$baseline.internalUnion
        newInternalPatches = $newInternal
        regression = (
            $privateRows.Count -gt $baselinePrivatePatches -or
            $privateAdded -gt $baselinePrivateAdded -or
            $internalCount -gt [int]$baseline.internalUnion -or
            $newInternal.Count -gt 0
        )
    }
}

$exceedsMaxPatches = ($MaxPatches -gt 0 -and $rows.Count -gt $MaxPatches)
$exceedsMaxAdded = ($MaxAdded -gt 0 -and $addedTotal -gt $MaxAdded)
$failed = $false
if ($FailOnRegression) {
    if (-not $comparison) { throw "baseline missing for -FailOnRegression: $BaselinePath" }
    if ($comparison.regression) { $failed = $true }
    if ($capabilityErrors.Count -gt 0) { $failed = $true }
}
if ($exceedsMaxPatches -or $exceedsMaxAdded) { $failed = $true }

$payload = [ordered]@{
    patchDir = (Resolve-Path -LiteralPath $PatchDir).Path
    baselinePath = $BaselinePath
    patches = $rows.Count
    added = $addedTotal
    removed = $removedTotal
    capabilityMapPath = $capabilityMapPath
    capabilityErrors = @($capabilityErrors)
    privateInProcessPatches = $privateRows.Count
    privateInProcessAdded = $privateAdded
    privateInProcessRemoved = $privateRemoved
    maintenance = $maintenanceBreakdown
    oiKitPatches = $oiKitCount
    stateMachinePatches = $stateMachineCount
    bothPatches = $bothCount
    internalUnion = $internalCount
    internalUnionPercent = $internalPercent
    top5Added = $top5Added
    top5SharePercent = $top5Share
    top5 = @($topRows | ForEach-Object { [ordered]@{ file = $_.file; added = $_.added; removed = $_.removed } })
    exceedsMaxPatches = $exceedsMaxPatches
    exceedsMaxAdded = $exceedsMaxAdded
    comparison = $comparison
    failed = $failed
    rows = $rows
}

if ($Json) {
    $payload | ConvertTo-Json -Depth 8
} elseif ($Markdown) {
    Write-Host '| 文件 | 触达层 | + | - |'
    Write-Host '|---|---|---:|---:|'
    foreach ($row in $rows) {
        $markdownLayer = switch ($row.layer) {
            'oi-kit + state_machine' { 'oi-kit + state_machine' }
            'oi-kit internal' { 'oi-kit internal' }
            'goose state_machine internal' { 'goose state_machine internal' }
            default { 'other adapter surface' }
        }
        Write-Host ("| {0} | {1} | +{2} | -{3} |" -f $row.file, $markdownLayer, $row.added, $row.removed)
    }
    [Console]::Error.WriteLine(
        "patches={0} added={1} removed={2} oi_kit={3} state_machine={4} both={5} internal_union={6} ({7}%) top5_added={8} ({9}%) failed={10}" -f
        $rows.Count, $addedTotal, $removedTotal, $oiKitCount, $stateMachineCount, $bothCount, $internalCount, $internalPercent, $top5Added, $top5Share, $failed
    )
} else {
    Write-Output ("patches={0} added={1} removed={2}" -f $rows.Count, $addedTotal, $removedTotal)
    Write-Output ("private in-process: patches={0} added={1} removed={2}" -f $privateRows.Count, $privateAdded, $privateRemoved)
    Write-Output ("maintenance: " + (($maintenanceBreakdown.Keys | ForEach-Object { "$_=$($maintenanceBreakdown[$_].patches)" }) -join ' '))
    foreach ($capabilityError in $capabilityErrors) {
        Write-Output ("capability map error: {0}" -f $capabilityError)
    }
    Write-Output ("touches: oi-kit={0} state_machine={1} both={2} internal_union={3} ({4}%)" -f $oiKitCount, $stateMachineCount, $bothCount, $internalCount, $internalPercent)
    Write-Output ("top5 added={0} ({1}% of all added lines)" -f $top5Added, $top5Share)
    foreach ($row in $topRows) {
        Write-Output ("  {0}: +{1}/-{2} [{3}]" -f $row.file, $row.added, $row.removed, $row.layer)
    }
    if ($comparison) {
        Write-Output ("baseline {0}: patches {1:+0;-0;0}, added {2:+0;-0;0}, removed {3:+0;-0;0}, private_in_process {4:+0;-0;0}, private_added {5:+0;-0;0}, oi-kit {6:+0;-0;0}, state_machine {7:+0;-0;0}, internal_union {8:+0;-0;0}" -f
            $comparison.baselineDate, $comparison.patchesDelta, $comparison.addedDelta, $comparison.removedDelta, $comparison.privateInProcessPatchesDelta, $comparison.privateInProcessAddedDelta, $comparison.oiKitDelta, $comparison.stateMachineDelta, $comparison.internalUnionDelta)
        if ($newInternal.Count -gt 0) {
            Write-Output ("new internal patches: {0}" -f ($newInternal -join ', '))
        } else {
            Write-Output 'new internal patches: none'
        }
    } else {
        Write-Output ("baseline not found (compare skipped): {0}" -f $BaselinePath)
    }
    if ($exceedsMaxPatches) { Write-Output ("EXCEEDS max patches: {0} > {1}" -f $rows.Count, $MaxPatches) }
    if ($exceedsMaxAdded) { Write-Output ("EXCEEDS max added lines: {0} > {1}" -f $addedTotal, $MaxAdded) }
    if ($failed) {
        Write-Output 'result=FAIL'
    } elseif ($FailOnRegression -or $MaxPatches -gt 0 -or $MaxAdded -gt 0) {
        Write-Output 'result=PASS'
    } else {
        Write-Output 'result=REPORT_ONLY'
    }
}

if ($failed) { exit 1 }
exit 0

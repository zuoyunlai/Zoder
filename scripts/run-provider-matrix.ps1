param(
    [string]$TaskNames = 'read,edit,recover',
    [string]$OutDir = 'docs/evaluation/m2-runs'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$OutputEncoding = [Console]::OutputEncoding

$Root = Split-Path -Parent $PSScriptRoot
$OutDir = [IO.Path]::GetFullPath((Join-Path $Root $OutDir))
$Goose = Join-Path $Root 'apps\desktop\src-tauri\binaries\zoder-engine-x86_64-pc-windows-msvc.exe'
$IsolatedAppData = Join-Path $env:LOCALAPPDATA 'Zoder\goose-home'
$TaskDir = Join-Path $Root '.build\eval-tasks'

$providers = @(
    @{ Name = 'deepseek'; Provider = 'zoder-deepseek'; Model = 'deepseek-chat'; KeyEnv = 'DEEPSEEK_API_KEY' },
    @{ Name = 'qwen'; Provider = 'zoder-qwen'; Model = 'qwen-max'; KeyEnv = 'DASHSCOPE_API_KEY' },
    @{ Name = 'glm'; Provider = 'zoder-glm'; Model = 'glm-4.5'; KeyEnv = 'ZHIPU_API_KEY' },
    @{ Name = 'kimi'; Provider = 'zoder-kimi'; Model = 'kimi-k2-0711-preview'; KeyEnv = 'MOONSHOT_API_KEY' },
    @{ Name = 'doubao'; Provider = 'zoder-doubao'; Model = 'ep-xxxxxxxx'; KeyEnv = 'ARK_API_KEY' }
)

$TaskPrompts = @{
    read = '读取 README.md 前 10 行并一句话总结，必须使用工具读取。'
    edit = '运行 node calc.test.js，如果失败请找到并修复 calc.js，再重新运行直到通过。'
    recover = '运行命令 not-a-real-command-xyz，失败后改用 echo recovered 验证恢复。'
}

New-Item -ItemType Directory -Force $OutDir | Out-Null
New-Item -ItemType Directory -Force $TaskDir | Out-Null

@'
# 评测样例
这是用于 M2 评测的中文 README。
第二行：工具调用需要稳定。
第三行：Windows 编码应为 UTF-8。
第四行：diff 应显示文件路径与增删行。
第五行：失败恢复需要明确提示。
第六行：长上下文不应丢失任务目标。
第七行：权限审批应展示命令参数。
第八行：会话恢复应保留历史。
第九行：项目树应只读展示。
第十行：以上内容用于 read 任务总结。
'@ | Set-Content (Join-Path $TaskDir 'README.md') -Encoding utf8

@'
export function add(a, b) { return a - b; }
export function multiply(a, b) { return a * b; }
'@ | Set-Content (Join-Path $TaskDir 'calc.js') -Encoding utf8

@'
import assert from "node:assert";
import { add, multiply } from "./calc.js";
assert.equal(add(2, 3), 5);
assert.equal(multiply(4, 5), 20);
console.log("ALL TESTS PASSED");
'@ | Set-Content (Join-Path $TaskDir 'calc.test.js') -Encoding utf8

'{"type":"module"}' | Set-Content (Join-Path $TaskDir 'package.json') -Encoding utf8

$selected = $TaskNames.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $TaskPrompts.ContainsKey($_) }

$envNames = @('APPDATA', 'GOOSE_PROVIDER', 'GOOSE_MODEL', 'GOOSE_SHELL', 'GOOSE_DISABLE_TELEMETRY') + @($providers | ForEach-Object { $_.KeyEnv })
$envNames = $envNames | Select-Object -Unique
$envSnapshot = @{}
foreach ($name in $envNames) {
    $envSnapshot[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

try {
foreach ($provider in $providers) {
    $key = [Environment]::GetEnvironmentVariable($provider.KeyEnv)
    if ([string]::IsNullOrWhiteSpace($key)) {
        $key = [Environment]::GetEnvironmentVariable($provider.KeyEnv, 'User')
    }
    if ([string]::IsNullOrWhiteSpace($key)) {
        $key = [Environment]::GetEnvironmentVariable($provider.KeyEnv, 'Machine')
    }
    if ([string]::IsNullOrWhiteSpace($key)) {
        Write-Host "SKIP $($provider.Name): $($provider.KeyEnv) is not set"
        continue
    }

    foreach ($taskName in $selected) {
        $log = Join-Path $OutDir "$($provider.Name)-$taskName.log"
        $start = Get-Date
        $runDir = Join-Path $TaskDir ("run-{0}-{1}" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $taskName)
        New-Item -ItemType Directory -Force $runDir | Out-Null
        foreach ($file in 'README.md', 'calc.js', 'calc.test.js', 'package.json') {
            $source = Join-Path $TaskDir $file
            if (Test-Path $source) {
                Copy-Item $source (Join-Path $runDir $file) -Force
            }
        }
        $env:APPDATA = $IsolatedAppData
        $env:GOOSE_PROVIDER = $provider.Provider
        $env:GOOSE_MODEL = $provider.Model
        $env:GOOSE_SHELL = 'powershell'
        $env:GOOSE_DISABLE_TELEMETRY = '1'

        $job = Start-Job -ScriptBlock {
            param($Goose, $RunDir, $Prompt, $KeyName, $Key)
            Set-Location $RunDir
            Set-Item -Path "Env:$KeyName" -Value $Key
            & $Goose run --no-session -t $Prompt 2>&1
            "EXIT:$LASTEXITCODE"
        } -ArgumentList $Goose, $runDir, $TaskPrompts[$taskName], $provider.KeyEnv, $key

        $finished = Wait-Job $job -Timeout 300
        $code = 'timeout'
        if ($null -ne $finished) {
            $code = 'unknown'
        } else {
            Stop-Job $job
        }
        $output = Receive-Job $job
        Remove-Job $job -Force
        $exitLine = $output | Where-Object { $_ -is [string] -and $_ -like 'EXIT:*' } | Select-Object -Last 1
        if ($null -ne $exitLine) {
            $code = $exitLine -replace '^EXIT:', ''
            $output = $output | Where-Object { $_ -ne $exitLine }
        }
        $output | Out-File -FilePath $log -Encoding utf8
        $elapsed = [int]((Get-Date) - $start).TotalSeconds
        Write-Host "$($provider.Name)/$taskName exit=$code seconds=$elapsed log=$log"
    }
}
}
finally {
    foreach ($name in $envNames) {
        $value = $envSnapshot[$name]
        if ($null -eq $value) {
            Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue
        } else {
            Set-Item -Path "Env:$name" -Value $value
        }
    }
}

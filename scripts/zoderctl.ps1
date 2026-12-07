# Drives the running Zoder desktop app over its loopback JSON-RPC endpoint.
# Start it first in Settings -> Pairing -> Start local control.
$ErrorActionPreference = "Stop"

function Show-Usage {
  Write-Host @"
Usage:
  zoderctl.ps1 version
  zoderctl.ps1 capabilities
  zoderctl.ps1 session list
  zoderctl.ps1 session open <sessionId>
  zoderctl.ps1 prompt send <sessionId|-> <text...>
  zoderctl.ps1 permission answer <sessionId> <optionId>
  zoderctl.ps1 schedule run <jobId>
"@
}

function Fail([string]$Message) {
  Write-Host $Message -ForegroundColor Red
  exit 1
}

if ($args.Count -eq 0) {
  Show-Usage
  exit 1
}
if ($args[0] -in @("-h", "--help", "help")) {
  Show-Usage
  exit 0
}

$root = Join-Path $env:LOCALAPPDATA "Zoder"
$discoveryPath = Join-Path $root "local-control.json"
$tokenPath = Join-Path $root "local-control.token"
if (-not (Test-Path $discoveryPath) -or -not (Test-Path $tokenPath)) {
  Fail "本地控制未启动。请在 Zoder 设置 -> 配对 -> 启动本地控制。"
}

$method = $null
$params = @{}
switch ($args[0]) {
  "version" {
    $method = "app.version"
  }
  "capabilities" {
    $method = "local-control.capabilities"
  }
  "session" {
    if ($args.Count -lt 2) { Show-Usage; exit 1 }
    switch ($args[1]) {
      "list" {
        $method = "session.list"
      }
      "open" {
        if ($args.Count -lt 3) { Show-Usage; exit 1 }
        $method = "session.open"
        $params.sessionId = $args[2]
      }
      default { Show-Usage; exit 1 }
    }
  }
  "prompt" {
    if ($args.Count -lt 4 -or $args[1] -ne "send") { Show-Usage; exit 1 }
    $method = "prompt.send"
    if ($args[2] -ne "-") { $params.sessionId = $args[2] }
    $params.text = ($args[3..($args.Count - 1)] -join " ")
  }
  "permission" {
    if ($args.Count -lt 4 -or $args[1] -ne "answer") { Show-Usage; exit 1 }
    $method = "permission.answer"
    $params.sessionId = $args[2]
    $params.optionId = $args[3]
  }
  "schedule" {
    if ($args.Count -lt 3 -or $args[1] -ne "run") { Show-Usage; exit 1 }
    $method = "schedule.run"
    $params.id = $args[2]
  }
  default { Show-Usage; exit 1 }
}

$discovery = Get-Content -Raw $discoveryPath | ConvertFrom-Json
$token = (Get-Content -Raw $tokenPath).Trim()
$body = @{
  jsonrpc = "2.0"
  id = 1
  method = $method
  params = $params
} | ConvertTo-Json -Depth 8 -Compress

try {
  $response = Invoke-RestMethod `
    -Method Post `
    -Uri ("http://127.0.0.1:" + $discovery.port + "/rpc") `
    -Headers @{ Authorization = "Bearer $token" } `
    -ContentType "application/json" `
    -Body $body
} catch {
  $detail = $_.ErrorDetails.Message
  if ($detail) { Fail $detail }
  Fail $_.Exception.Message
}

if ($response.error) {
  Fail ("{0} (code {1})" -f $response.error.message, $response.error.code)
}
$response.result | ConvertTo-Json -Depth 8

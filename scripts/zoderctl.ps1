# Drives the running Zoder desktop app over its loopback JSON-RPC endpoint.
# Start it first in Settings -> Pairing -> Start local control.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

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
  zoderctl.ps1 events [--session <id>] [--after <seq>]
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
  "events" {
    $method = "events.poll"
    $session = $null
    $after = $null
    $i = 1
    while ($i -lt $args.Count) {
      switch ($args[$i]) {
        "--session" {
          if ($i + 1 -ge $args.Count) { Show-Usage; exit 1 }
          $i++
          $session = $args[$i]
        }
        "--after" {
          if ($i + 1 -ge $args.Count) { Show-Usage; exit 1 }
          $i++
          $after = [int64]$args[$i]
        }
        default { Show-Usage; exit 1 }
      }
      $i++
    }
    $params.session = $session
    $params.after = $after
  }
  default { Show-Usage; exit 1 }
}

# Re-read on every call so a restarted app (new port or token) is picked up
# without restarting the events stream.
function Read-Connection {
  $current = Get-Content -Raw $discoveryPath | ConvertFrom-Json
  $currentToken = (Get-Content -Raw $tokenPath).Trim()
  if (-not $current.port -or -not $currentToken) {
    throw "本地控制信息不完整"
  }
  return @{ port = $current.port; token = $currentToken }
}

function Invoke-Rpc([string]$Method, [hashtable]$Params, [switch]$Transient) {
  $body = @{
    jsonrpc = "2.0"
    id = 1
    method = $Method
    params = $Params
  } | ConvertTo-Json -Depth 8 -Compress
  try {
    $connection = Read-Connection
  } catch {
    if ($Transient) { throw }
    Fail $_.Exception.Message
  }
  try {
    return Invoke-RestMethod `
      -Method Post `
      -Uri ("http://127.0.0.1:" + $connection.port + "/rpc") `
      -Headers @{ Authorization = "Bearer " + $connection.token } `
      -ContentType "application/json" `
      -Body $body
  } catch {
    if ($Transient) { throw }
    $detail = $_.ErrorDetails.Message
    if ($detail) { Fail $detail }
    Fail $_.Exception.Message
  }
}

if ($method -eq "events.poll") {
  $last = $after
  while ($true) {
    $poll = @{}
    if ($session) { $poll.session = $session }
    if ($null -ne $last) { $poll.after = $last }
    try {
      $response = Invoke-Rpc $method $poll -Transient
    } catch {
      [Console]::Error.WriteLine("连接中断，正在重连（reconnecting）…")
      Start-Sleep -Milliseconds 1000
      continue
    }
    if ($response.error) {
      Fail ("{0} (code {1})" -f $response.error.message, $response.error.code)
    }
    $result = $response.result
    if ($result.resync) {
      [Console]::Error.WriteLine("resync required: buffered events were dropped; continuing from seq $($result.seq)")
      $last = [int64]$result.seq
      continue
    }
    $events = @($result.events)
    if ($events.Count -eq 0) {
      if ($null -eq $last) { $last = [int64]$result.seq }
      Start-Sleep -Milliseconds 500
      continue
    }
    foreach ($event in $events) {
      $event | ConvertTo-Json -Depth 8 -Compress
      $last = [int64]$event.seq
    }
  }
}

$response = Invoke-Rpc $method $params
if ($response.error) {
  Fail ("{0} (code {1})" -f $response.error.message, $response.error.code)
}
$response.result | ConvertTo-Json -Depth 8

# Runs the unit and end-to-end tests in headless Microsoft Edge (or Chrome).
# Usage: powershell -ExecutionPolicy Bypass -File tests\run.ps1 [-Port 8080]
# Starts serve.ps1 when nothing is listening on the port. Exit code 1 means a test failed.
param([int]$Port = 8080, [int]$DebugPort = 9333, [int]$TimeoutSec = 120)

$root = Split-Path $PSScriptRoot -Parent
$base = "http://localhost:$Port"
$browser = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { Write-Error 'Microsoft Edge or Google Chrome is required.'; exit 2 }

function Test-Server {
  try { (Invoke-WebRequest "$base/index.html" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false }
}

$server = $null
if (-not (Test-Server)) {
  $server = Start-Process powershell -PassThru -WindowStyle Hidden -ArgumentList @('-ExecutionPolicy', 'Bypass', '-File', "$root\serve.ps1", '-Port', $Port)
  for ($i = 0; $i -lt 30 -and -not (Test-Server); $i++) { Start-Sleep -Milliseconds 300 }
}

function Invoke-Page([string]$url) {
  $profileDir = Join-Path $env:TEMP "flownourish-test-$([guid]::NewGuid().ToString('n'))"
  $proc = Start-Process -FilePath $browser -PassThru -ArgumentList @('--headless=new', '--disable-gpu', '--no-first-run',
    "--remote-debugging-port=$DebugPort", "--user-data-dir=$profileDir", $url)
  try {
    $ws = $null
    for ($i = 0; $i -lt 60 -and -not $ws; $i++) {
      Start-Sleep -Milliseconds 300
      try {
        $ws = ((Invoke-RestMethod "http://127.0.0.1:$DebugPort/json") | ForEach-Object { $_ } |
          Where-Object { $_.type -eq 'page' -and $_.url -like "$base/tests/*" } | Select-Object -First 1).webSocketDebuggerUrl
      } catch {}
    }
    if (-not $ws) { return 'CRASH could not connect to the browser' }
    $client = New-Object System.Net.WebSockets.ClientWebSocket
    $client.ConnectAsync([Uri]$ws, [Threading.CancellationToken]::None).Wait()
    $script:msgId = 0
    $read = {
      $script:msgId++
      $msg = @{ id = $script:msgId; method = 'Runtime.evaluate'; params = @{ returnByValue = $true
        expression = "document.getElementById('out') ? document.getElementById('out').textContent : 'RUNNING'" } } | ConvertTo-Json -Compress
      $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
      $client.SendAsync((New-Object ArraySegment[byte] -ArgumentList @(, $bytes)), 'Text', $true, [Threading.CancellationToken]::None).Wait()
      while ($true) {
        $sb = New-Object Text.StringBuilder
        do {
          $buf = New-Object byte[] 65536
          $r = $client.ReceiveAsync((New-Object ArraySegment[byte] -ArgumentList @(, $buf)), [Threading.CancellationToken]::None).Result
          [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $r.Count))
        } while (-not $r.EndOfMessage)
        $resp = $sb.ToString() | ConvertFrom-Json
        if ($resp.id -eq $script:msgId) { return $resp.result.result.value }
      }
    }
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    do { Start-Sleep -Milliseconds 500; $text = & $read } while ($text -like 'RUNNING*' -and (Get-Date) -lt $deadline)
    if ($text -like 'RUNNING*') { $text = 'CRASH timed out' }
    $client.Dispose()
    return $text
  } finally {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
    Remove-Item $profileDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$failed = $false
foreach ($suite in @('unit.html?ns=unit', 'e2e.html')) {
  Write-Host "`n=== tests/$suite ===" -ForegroundColor Cyan
  $text = Invoke-Page "$base/tests/$suite"
  foreach ($line in ($text -split "`n")) {
    $color = if ($line -match '^(FAIL|CRASH)') { 'Red' } elseif ($line -match '^RESULT') { 'Yellow' } else { 'Gray' }
    Write-Host $line -ForegroundColor $color
  }
  if ($text -notmatch 'RESULT \d+ passed, 0 failed') { $failed = $true }
}

if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
if ($failed) { Write-Host "`nSome tests failed." -ForegroundColor Red; exit 1 }
Write-Host "`nAll tests passed." -ForegroundColor Green

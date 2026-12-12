$ErrorActionPreference = 'Stop'

$Relay = Split-Path -Parent $PSScriptRoot
$App = Resolve-Path (Join-Path $Relay '..\..\..\apps\orchestrator')
$Port = if ($env:PORT) { $env:PORT } else { '8790' }
$Public = if ($env:SATURA_RELAY_PUBLIC_WEB) { $env:SATURA_RELAY_PUBLIC_WEB.TrimEnd('/') } else { '' }

function Fail($Text) {
  Write-Host ''
  Write-Host "satura relay: $Text" -ForegroundColor Red
  exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node 24 or newer is needed: https://nodejs.org' }
$Major = [int](node -p 'process.versions.node.split(".")[0]')
if ($Major -lt 24) { Fail "Node 24 or newer is needed, this is Node $(node -v)" }

$env:CI = 'true'
Push-Location $Relay
try {
  Write-Host 'Installing the relay'
  corepack pnpm@10.34.9 install --prod --frozen-lockfile --silent
  if ($LASTEXITCODE -ne 0) { Fail 'installing the relay failed' }
  if (-not (Test-Path (Join-Path $App 'node_modules\vite\bin\vite.js'))) {
    Write-Host 'Installing what the phone site build needs'
    $env:ELECTRON_SKIP_BINARY_DOWNLOAD = '1'
    Push-Location $App
    corepack pnpm@10.34.9 install --frozen-lockfile --ignore-scripts --silent
    $Code = $LASTEXITCODE
    Pop-Location
    if ($Code -ne 0) { Fail 'installing the phone site build failed' }
  }
  Write-Host 'Building the phone site into relay\m\app'
  $BuildLog = New-TemporaryFile
  node scripts/build-app.mjs *> $BuildLog
  if ($LASTEXITCODE -ne 0) { Get-Content $BuildLog | Write-Host; Fail 'building the phone site failed' }
  $VapidFile = Join-Path $Relay 'data\vapid.json'
  node scripts/vapid.mjs $VapidFile

  Write-Host ''
  Write-Host "Satura relay on http://localhost:$Port"
  if ($Public) {
    $Ws = ($Public -replace '^https:', 'wss:' -replace '^http:', 'ws:') + '/ws'
    Write-Host '  On each computer, in Satura Space: Settings > Mobile > Relay, paste'
    Write-Host "      $Ws"
    Write-Host "  On the phone, open $Public/m/ or scan the pairing code in Satura, which opens it."
    if ($Public.StartsWith('https://')) { Write-Host "  $Public must forward to http://localhost:$Port with WebSockets allowed." }
    else { Write-Host "  $Public is not https, so phones can't use it; only a browser on this computer can." }
  } else {
    Write-Host '  Phones need this relay behind an https origin with a valid certificate that forwards to'
    Write-Host "  http://localhost:$Port with WebSockets allowed (Tailscale Serve, a domain with Caddy, a"
    Write-Host '  Cloudflare Tunnel; see "Run your own relay" in packages\companion-app\README.md).'
    Write-Host '  Then run again with $env:SATURA_RELAY_PUBLIC_WEB set to https://<that origin> and paste'
    Write-Host '  wss://<that origin>/ws into Settings > Mobile > Relay in Satura Space on each computer.'
    Write-Host "  To try it from a browser on this computer only, paste ws://localhost:$Port/ws there."
  }
  Write-Host '  Game stream: on the same Wi-Fi it goes straight between phone and computer. Away from it the'
  Write-Host '  phone needs a TURN server, set with SATURA_RELAY_ICE_SERVERS (see the README).'
  Write-Host '  Stop with Ctrl+C.'
  Write-Host ''

  $env:NODE_ENV = 'production'
  $env:PORT = $Port
  $env:SATURA_RELAY_APP = Join-Path $Relay 'm\app'
  $env:SATURA_RELAY_PUBLIC_WEB = if ($Public) { $Public } else { "http://localhost:$Port" }
  $env:SATURA_RELAY_VAPID_FILE = $VapidFile
  node src/server.mjs
} finally {
  Pop-Location
}

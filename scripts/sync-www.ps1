Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$srcJs = Join-Path $root "js"
$dstJs = Join-Path $root "www\js"

New-Item -ItemType Directory -Force -Path $dstJs | Out-Null
Get-ChildItem -Path $srcJs -Filter "*.js" | ForEach-Object {
  Copy-Item $_.FullName (Join-Path $dstJs $_.Name) -Force
}
if (Test-Path (Join-Path $root "index.html")) {
  Copy-Item (Join-Path $root "index.html") (Join-Path $root "www\index.html") -Force
}
Write-Output "OK: js/ e index.html sincronizados hacia www/"

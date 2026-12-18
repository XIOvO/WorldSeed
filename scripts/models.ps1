[CmdletBinding(DefaultParameterSetName='Check')]
param(
  [Parameter(ParameterSetName='Init')][switch]$Init,
  [Parameter(ParameterSetName='List')][switch]$List,
  [Parameter(ParameterSetName='Check')][switch]$Live,
  [Parameter(ParameterSetName='Check')]
  [ValidateSet('character','summary','cognition','identity','initialization','opening','passage')]
  [string]$Task='character',
  [Parameter(ParameterSetName='List')][Parameter(ParameterSetName='Check')][string]$Config
)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$entry = Join-Path $PSScriptRoot '../src/model-check.ts'
if ($Init) {
  & $node $entry --init
  exit $LASTEXITCODE
}
$options = @()
if ($Config) { $options += @('--config', $Config) }
if ($List) {
  & $node $entry @options --list
  exit $LASTEXITCODE
}
$taskName = $Task.ToLowerInvariant()
$options += @('--task', $taskName)
if (!$Live) {
  & $node $entry @options
  exit $LASTEXITCODE
}
& $node $entry @options --target
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$previous = $env:WORLDSEED_PROBE_KEY
$secret = $null
try {
  $secret = Read-Host "API key for $taskName (hidden, one live request)" -AsSecureString
  $env:WORLDSEED_PROBE_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
  & $node $entry @options --live
  $result = $LASTEXITCODE
} finally {
  $env:WORLDSEED_PROBE_KEY = $previous
  if ($null -ne $secret) { $secret.Dispose() }
}
exit $result

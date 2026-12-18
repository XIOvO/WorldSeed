[CmdletBinding()]
param(
  [switch]$Live,
  [switch]$Suite,
  [switch]$Recall,
  [switch]$Shared,
  [ValidateRange(1,3)][int]$Repeat = 1,
  [ValidateRange(0.000001,0.10)][decimal]$Budget = 0.10
)
$ErrorActionPreference = 'Stop'
if ($Repeat -gt 1 -and $Live -and -not $Suite) { throw 'Use -Suite for repeated runs.' }
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$entry = Join-Path $PSScriptRoot '../src/jev-eval.ts'
$options = @('--repeat', "$Repeat", '--budget', $Budget.ToString('0.000000',[Globalization.CultureInfo]::InvariantCulture))
if ($Recall -and $Shared) { throw 'Choose -Recall or -Shared.' }
if ($Recall -or $Shared) {
  if ($Suite -or $PSBoundParameters.ContainsKey('Repeat') -or $PSBoundParameters.ContainsKey('Budget')) { throw 'Use -Recall or -Shared alone or with -Live.' }
  $entry = Join-Path $PSScriptRoot '../src/jev-recall-demo.ts'
  $options = @()
  if ($Shared) { $options += '--shared' }
}
if ($Suite) { $options += '--suite' }
if ($Live) { $options += '--live' }
$secret = $null
$previous = $null
try {
  if ($Live) {
    $previous = $env:TYPESAFE_API_KEY
    if ([string]::IsNullOrWhiteSpace($previous)) {
      $secret = Read-Host 'TypeSafe API key (hidden)' -AsSecureString
      $env:TYPESAFE_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
    }
  }
  & $node $entry @options
  $result = $LASTEXITCODE
} finally {
  if ($null -ne $secret) {
    $env:TYPESAFE_API_KEY = $previous
    $secret.Dispose()
  }
}
exit $result

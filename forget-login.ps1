# Run this locally to forget only the Bratbot sign-in saved by this project.
$ErrorActionPreference='Stop'
$vault=Join-Path $env:LOCALAPPDATA 'BratbotMCP\owner.dpapi'
if (Test-Path -LiteralPath $vault -PathType Leaf) {
    Remove-Item -LiteralPath $vault
    Write-Output 'Saved Bratbot sign-in removed. Close any open Bratbot client to end its current session.'
} else {Write-Output 'No saved Bratbot sign-in found.'}

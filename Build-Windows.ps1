$ErrorActionPreference='Stop'
$env:DOTNET_CLI_TELEMETRY_OPTOUT='1'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE='false'
$env:DOTNET_NOLOGO='1'
$env:BRATBOT_WORKDIR=$PSScriptRoot
$build=Join-Path $env:LOCALAPPDATA 'BratbotMCP\panel-build'
$exe=Join-Path $build 'bin\Bratbot\release\Bratbot.exe'
$project=Join-Path $PSScriptRoot 'windows-panel\Bratbot.csproj'
function Invoke-BratbotBuildStep([string]$Bin,[string[]]$Options,[int]$Timeout) {
    $descriptor = [System.Diagnostics.ProcessStartInfo]::new()
    $descriptor.FileName = $Bin
    $descriptor.WorkingDirectory = $PSScriptRoot
    $descriptor.UseShellExecute = $false
    $descriptor.CreateNoWindow = $true
    foreach ($arg in $Options) { $descriptor.ArgumentList.Add($arg) }
    $p=[System.Diagnostics.Process]::Start($descriptor)
    try {
        if (-not $p.WaitForExit($Timeout)) {
            $p.Kill($true)
            throw "Timed out in $Bin"
        }
        if ($p.ExitCode -ne 0) {throw "Failed in $Bin with exit code $($p.ExitCode)"}
    } finally { $p.Dispose() }
}
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Run in PowerShell 7.' }
Invoke-BratbotBuildStep 'dotnet.exe' @('build',$project,'-c','Release','--artifacts-path',$build,'--disable-build-servers') 90000
Invoke-BratbotBuildStep $exe @('--self-test') 25000
Invoke-BratbotBuildStep $exe @('--self-test','--demo') 35000
Write-Output "Windows panel and local demo display tests passed. $exe"

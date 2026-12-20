# Install the pinned runtime outside the workspace. Run from an interactive Windows session.
$ErrorActionPreference='Stop'
$destination=Join-Path $env:LOCALAPPDATA 'BratbotMCP\runtime-v2'
$node=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$npm=(Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
if ([version](& $node -p 'process.versions.node') -lt [version]'22.15.0') { throw 'Node 22.15 or newer is required.' }
$cursor=[IO.DirectoryInfo]$destination
while ($null -ne $cursor) {
    if (Test-Path -LiteralPath (Join-Path $cursor.FullName '.git')) {throw 'The dependency directory must be outside all Git worktrees.'}
    if ($cursor.Exists -and ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Unexpected linked path in runtime directory.'}
    $cursor=$cursor.Parent
}
$null=New-Item -ItemType Directory -Path $destination -Force
$modules=Join-Path $destination 'node_modules'
if ((Test-Path -LiteralPath $modules) -and ((Get-Item -LiteralPath $modules).Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Unexpected runtime link.'}
foreach ($name in @('package.json','package-lock.json')) {
    $inputPath=Join-Path $PSScriptRoot $name
    $outputPath=Join-Path $destination $name
    if (Test-Path -LiteralPath $outputPath) {
        if ((Get-FileHash -LiteralPath $inputPath).Hash -ne (Get-FileHash -LiteralPath $outputPath).Hash) {throw "Existing $name differs. Use a new runtime directory for dependency changes."}
    } else {
        Copy-Item -LiteralPath $inputPath -Destination $outputPath
    }
}
if (-not (Test-Path -LiteralPath $modules)) {
    & $npm ci --prefix $destination --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {throw 'Runtime installation failed.'}
}
Push-Location -LiteralPath $PSScriptRoot
try {
    & $node --test --test-reporter=spec
    if ($LASTEXITCODE -ne 0) {throw 'Offline checks failed.'}
} finally { Pop-Location }

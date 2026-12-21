# Optional offline synthesis. Supply the two original files listed in VOICES.md.
param([Parameter(Mandatory)][string]$ModelDirectory)
$ErrorActionPreference='Stop'
if (-not $IsWindows -or -not [IO.Path]::IsPathFullyQualified($env:LOCALAPPDATA)) {
    throw 'Run in PowerShell 7 on Windows with a local application data directory.'
}
$base=Join-Path $env:LOCALAPPDATA 'BratbotMCP\kokoro-v1'
$venv=Join-Path $base 'venv'
$python=Join-Path $venv 'Scripts\python.exe'
$cursor=[IO.DirectoryInfo]$venv
while ($null -ne $cursor) {
    if ((Test-Path -LiteralPath (Join-Path $cursor.FullName '.git')) -or
        ($cursor.Exists -and ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw 'Use a dedicated local voice environment outside Git worktrees and linked directories.'
    }
    $cursor=$cursor.Parent
}

$models=@{
    'kokoro-v1.0.onnx'='7D5DF8ECF7D4B1878015A32686053FD0EEBE2BC377234608764CC0EF3636A6C5'
    'voices-v1.0.bin'='BCA610B8308E8D99F32E6FE4197E7EC01679264EFED0CAC9140FE9C29F1FBF7D'
}
function Assert-VoiceFile([string]$Directory,[string]$Name) {
    $path=Join-Path $Directory $Name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or
        ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $models[$Name]) {
        throw "Missing, linked or incorrect Kokoro file $Name. Check the release in VOICES.md."
    }
}
foreach ($name in $models.Keys) {
    Assert-VoiceFile $ModelDirectory $name
    if (Test-Path -LiteralPath (Join-Path $base $name)) { Assert-VoiceFile $base $name }
}

if (-not (Test-Path -LiteralPath $venv)) {
    & uv.exe venv --no-config --no-project --python 3.12 $venv
    if ($LASTEXITCODE) { throw 'Voice environment creation failed.' }
}
if (-not (Test-Path -LiteralPath $python -PathType Leaf) -or
    -not (Test-Path -LiteralPath (Join-Path $venv 'pyvenv.cfg') -PathType Leaf)) {
    throw 'Unexpected voice environment.'
}
& uv.exe pip install --no-config --python $python --only-binary :all: --no-progress 'kokoro-onnx==0.6.1'
if ($LASTEXITCODE) { throw 'Voice dependencies failed.' }
foreach ($name in $models.Keys) {
    $destination=Join-Path $base $name
    if (-not (Test-Path -LiteralPath $destination)) {
        Copy-Item -LiteralPath (Join-Path $ModelDirectory $name) -Destination $destination
        Assert-VoiceFile $base $name
    }
}

$previous=$env:BRATBOT_TEST_VOICES
try {
    $env:BRATBOT_TEST_VOICES='1'
    & node.exe --test (Join-Path $PSScriptRoot 'synthesize.test.mjs')
    if ($LASTEXITCODE) { throw 'Local voice checks failed.' }
} finally {
    $env:BRATBOT_TEST_VOICES=$previous
}

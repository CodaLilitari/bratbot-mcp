# Optional image motion estimates. Run after setup.ps1, with uv on PATH.
$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'BratbotMCP\motion'
$venv=Join-Path $base 'venv'
$python=Join-Path $venv 'Scripts\python.exe'
$cursor=[IO.DirectoryInfo]$venv
while ($null -ne $cursor) {
    if ((Test-Path -LiteralPath (Join-Path $cursor.FullName '.git')) -or
        ($cursor.Exists -and ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw 'Use a dedicated local motion environment outside Git worktrees.'
    }
    $cursor=$cursor.Parent
}
if (-not (Test-Path -LiteralPath $venv)) {
    & uv.exe venv --python 3.12 $venv
    if ($LASTEXITCODE) { throw 'Motion environment creation failed.' }
}
if (-not (Test-Path -LiteralPath $python)) { throw 'Unexpected virtual environment.' }
& uv.exe pip install --python $python --only-binary :all: --no-progress 'numpy==2.2.6' 'opencv-python-headless==4.12.0.88'
if ($LASTEXITCODE) { throw 'Motion dependency installation failed.' }
$previous=$env:BRATBOT_TEST_MOTION
try {
    $env:BRATBOT_TEST_MOTION='1'
    & node.exe --test (Join-Path $PSScriptRoot 'motion.test.mjs')
    if ($LASTEXITCODE) { throw 'Synthetic image tests failed.' }
} finally {
    $env:BRATBOT_TEST_MOTION=$previous
}

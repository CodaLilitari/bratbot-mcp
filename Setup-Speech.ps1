# Optional English recognition. Run after setup.ps1, with uv on PATH.
$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'BratbotMCP\speech'
$venv=Join-Path $base 'venv'
$python=Join-Path $venv 'Scripts\python.exe'
$cursor=[IO.DirectoryInfo]$venv
while ($null -ne $cursor) {
    if ((Test-Path -LiteralPath (Join-Path $cursor.FullName '.git')) -or
        ($cursor.Exists -and ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw 'Use a dedicated local speech environment outside Git worktrees.'
    }
    $cursor=$cursor.Parent
}
if (-not (Test-Path -LiteralPath $venv)) {
    & uv.exe venv --python 3.12 $venv
    if ($LASTEXITCODE) { throw 'Speech environment creation failed.' }
}
if (-not (Test-Path -LiteralPath $python)) { throw 'Unexpected virtual environment.' }
& uv.exe pip install --python $python --only-binary :all: --no-progress 'faster-whisper==1.2.1'
if ($LASTEXITCODE) { throw 'Speech dependencies failed.' }
& $python -I -B -c "from huggingface_hub import snapshot_download; import sys; snapshot_download('Systran/faster-whisper-small.en', revision='d1d751a5f8271d482d14ca55d9e2deeebbae577f', token=False, cache_dir=sys.argv[1], allow_patterns=['config.json','model.bin','tokenizer.json','vocabulary.txt'])" (Join-Path $env:USERPROFILE '.cache\huggingface\hub')
if ($LASTEXITCODE) { throw 'Speech model unavailable.' }
$previous=$env:BRATBOT_TEST_SPEECH
try {
    $env:BRATBOT_TEST_SPEECH='1'
    & node.exe --test (Join-Path $PSScriptRoot 'synthesize.test.mjs') (Join-Path $PSScriptRoot 'transcribe.test.mjs')
    if ($LASTEXITCODE) { throw 'Speech checks failed. Check English Microsoft Zira Desktop and the downloaded model.' }
} finally {
    $env:BRATBOT_TEST_SPEECH=$previous
}

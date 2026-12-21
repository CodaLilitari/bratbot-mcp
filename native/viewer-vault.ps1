param([Parameter(Mandatory)][ValidateSet('Read','Create','Remove')][string]$Mode)
$ErrorActionPreference='Stop'
if (-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) {exit 3}
if ([Console]::ReadLine() -ne 'Bratbot-viewer-v1') {exit 3}
Add-Type -AssemblyName System.Security
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
$encoding=[Text.Encoding]::UTF8
$context=$encoding.GetBytes('BratbotMCP viewer v1 | http://127.0.0.1:18123')
$folder=Join-Path $env:LOCALAPPDATA 'BratbotMCP'
$vault=Join-Path $folder 'viewer.dpapi'
$null=[IO.Directory]::CreateDirectory($folder)
$lock=[IO.File]::Open($vault+'.lock','OpenOrCreate','ReadWrite','None')
try {
    if ($Mode -eq 'Create') {
        $plain=$encoding.GetBytes([Console]::ReadLine())
        if ($plain.Length -gt 8192 -or $plain.Length -lt 32) {exit 3}
        try { $sealed=[Security.Cryptography.ProtectedData]::Protect($plain,$context,$scope) }
        finally { [Array]::Clear($plain,0,$plain.Length) }
        $tmp=$vault+'.'+[guid]::NewGuid().ToString('N')
        try {
            [IO.File]::WriteAllBytes($tmp,$sealed)
            [IO.File]::Move($tmp,$vault)
        } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
        [Console]::WriteLine('true')
    } elseif (-not [IO.File]::Exists($vault)) {
        [Console]::WriteLine('null')
    } else {
        if ((Get-Item -LiteralPath $vault).Length -gt 16384) {exit 3}
        $plain=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($vault),$context,$scope)
        try {
            $record=$encoding.GetString($plain)
            if ($Mode -eq 'Read') { [Console]::WriteLine($record) }
            elseif ($record -ceq [Console]::ReadLine()) {
                [IO.File]::Delete($vault)
                [Console]::WriteLine('true')
            } else { exit 3 }
        } finally { [Array]::Clear($plain,0,$plain.Length) }
    }
} finally { $lock.Dispose() }

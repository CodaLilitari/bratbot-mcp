param([ValidateSet('Login','Verify','Code','Check','Notice','SaveSession','Saved')][string]$Mode='Check')
$ErrorActionPreference = 'Stop'
if (-not [Console]::IsOutputRedirected -or -not [Console]::IsInputRedirected) { exit 3 }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
if ($Mode -eq 'Check') {exit 0}
# Only the local parent receives a reply, via an anonymous child pipe.
if ([Console]::ReadLine() -ne 'Bratbot-local-prompt-v1') {exit 3}
$notice = [Console]::ReadLine()
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
if ($Mode -in @('Login','SaveSession','Saved')) {
    Add-Type -AssemblyName System.Security
    $vault = Join-Path $env:LOCALAPPDATA 'BratbotMCP\owner.dpapi'
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    $encoding = [Text.Encoding]::UTF8
    if ($Mode -eq 'SaveSession') {
        $data=ConvertFrom-Json -InputObject $notice
        if (-not ($data.session.accessToken -and $data.session.uid -and $data.session.deviceId)) {exit 3}
        $plain=$encoding.GetBytes($notice)
        try {
            $sealed=[Security.Cryptography.ProtectedData]::Protect($plain,$null,$scope)
            $temporary=$vault+'.'+[guid]::NewGuid().ToString('N')
            [IO.File]::WriteAllBytes($temporary,$sealed)
            if ([IO.File]::Exists($vault)) {
                [IO.File]::Replace($temporary,$vault,[NullString]::Value)
            } else {
                [IO.File]::Move($temporary,$vault)
            }
        } finally { [Array]::Clear($plain,0,$plain.Length) }
        [Console]::WriteLine('{"approved":true}')
        exit 0
    }
    if ([IO.File]::Exists($vault)) {
        try {
            $encrypted=[IO.File]::ReadAllBytes($vault)
            $plain=[Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,$scope)
            try { $stored=ConvertFrom-Json -InputObject ($encoding.GetString($plain)) }
            finally { [Array]::Clear($plain,0,$plain.Length) }
            if ($stored.session.accessToken -and $stored.session.country -match '^[A-Z]{2}$') {
                $result=@{approved=$true;session=$stored.session;country=$stored.session.country}
                [Console]::WriteLine(($result | ConvertTo-Json -Depth 4 -Compress))
                exit 0
            }
        } catch { }
    }
}
if ($Mode -eq 'Saved') {exit 4}
$form = New-Object System.Windows.Forms.Form
$form.Text = if ($Mode -eq 'Login') {'Bratbot MCP  |  Local read-only test'} else {'Bratbot  |  Local client'}
$form.FormBorderStyle = 'FixedDialog'
$form.StartPosition = 'CenterScreen'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.AutoScaleMode = 'Dpi'
$form.Font = New-Object System.Drawing.Font('Segoe UI',10)
$form.ClientSize = New-Object System.Drawing.Size(490,355)
function Add-DialogControl ($kind, $caption, $x, $y, $width, $height) {
    $item = New-Object "System.Windows.Forms.$kind"
    $item.SetBounds($x,$y,$width,$height)
    $item.Text = $caption
    $form.Controls.Add($item)
    return $item
}
if ($Mode -eq 'Notice') {
    $null = Add-DialogControl Label 'Bratbot read-only check' 22 20 446 30
    $null = Add-DialogControl Label $notice 22 65 446 185
    $label='Close'
} elseif ($Mode -eq 'Login') {
    $null = Add-DialogControl Label 'Sign in to ECOVACS HOME' 22 16 440 26
    $details='Local client using the unofficial ecovacs-deebot library. It contacts ECOVACS over HTTPS to check Bratbot. No movement, audio or video. Credentials stay out of chat.'
    $null = Add-DialogControl Label $details 22 48 444 92
    $null = Add-DialogControl Label 'Account email' 22 148 143 25
    $account = Add-DialogControl TextBox '' 169 145 295 30
    $null = Add-DialogControl Label 'Password' 22 192 143 25
    $secret = Add-DialogControl TextBox '' 169 189 295 30
    $secret.UseSystemPasswordChar = $true
    $null = Add-DialogControl Label 'Account country' 22 236 146 28
    $region = Add-DialogControl TextBox 'US' 169 233 67 28
    $region.MaxLength = 2
    $null = Add-DialogControl Label 'Two-letter country code' 250 236 210 30
    $remember=Add-DialogControl CheckBox 'Remember sign-in for this Windows user (encrypted)' 22 266 452 31
    $remember.Checked=$false
    $form.ClientSize=New-Object System.Drawing.Size(490,412)
    $null=Add-DialogControl Label 'Other programs running as you can use saved credentials.' 22 302 455 38
    $label='Sign in and read'
} elseif ($Mode -eq 'Verify') {
    $null = Add-DialogControl Label 'ECOVACS requires verification of this local client. Request a verification email from ECOVACS? This window closes while the request runs. A code box or an error message will follow. Enter the code only in the local window.' 22 25 445 210
    $label='Request email'
} else {
    $null = Add-DialogControl Label 'Enter the one-time code from ECOVACS to verify this client. Enter it here only. Do not paste it into chat.' 22 25 445 100
    $secret = Add-DialogControl TextBox '' 22 140 435 32
    $secret.UseSystemPasswordChar = $true
    $label='Verify'
}
$cancel = Add-DialogControl Button 'Cancel' 154 290 134 42
$cancel.DialogResult = 'Cancel'
$form.CancelButton=$cancel
if ($Mode -eq 'Notice') {$cancel.Visible=$false}
$ok=Add-DialogControl Button $label 300 290 164 42
if ($Mode -eq 'Login') {
    $ok.Top=352
    $cancel.Top=352
}
$ok.Add_Click({
    if ($Mode -eq 'Login' -and ($account.Text.Trim().Length -lt 1 -or $region.Text -notmatch '^[a-zA-Z]{2}$')) {return}
    if ($Mode -in @('Code','Login') -and -not $secret.Text.Length) {return}
    $form.DialogResult='OK'
})
$form.AcceptButton=$ok
$form.Add_Shown({
    $form.WindowState='Normal'
    $form.Show()
    $form.Activate()
    if ($Mode -eq 'Login') {$null=$account.Focus()}
})
$timeout = New-Object System.Windows.Forms.Timer
$timeout.Interval = if ($Mode -eq 'Login') {600000} else {300000}
$timeout.Add_Tick({$form.Close()})
$timeout.Start()
try {
    if ($form.ShowDialog() -ne 'OK') {exit 2}
    $result = @{approved=$true}
    if ($Mode -eq 'Login') { $result.account=$account.Text.Trim(); $result.country=$region.Text.ToUpperInvariant() }
    if ($Mode -in @('Code','Login')) { $result.input=$secret.Text; $secret.Clear() }
    if ($Mode -eq 'Login' -and $remember.Checked) {
        $result.remembered=$true
    }
    [Console]::WriteLine(($result | ConvertTo-Json -Compress))
} finally {
    $timeout.Dispose()
    $form.Dispose()
}

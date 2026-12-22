# The window a person uses to allow and stop driving. It never contacts the robot.
# Its parent reads asking, allowed, beat and stopped from it. Closing it ends driving.
param([switch]$Check)
$ErrorActionPreference = 'Stop'
if (-not [Console]::IsOutputRedirected -or -not [Console]::IsInputRedirected) { exit 3 }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
if ($Check) { exit 0 }
$parent = New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding($false)))
if ($parent.ReadLine() -ne 'Bratbot-drive-window-v1') { exit 3 }
$terms = ConvertFrom-Json -InputObject $parent.ReadLine()
$minutes = [int]$terms.minutes
$moves = [int]$terms.moves
if ($minutes -lt 1 -or $minutes -gt 30 -or $moves -lt 1 -or $moves -gt 60) { exit 3 }
$who = [regex]::Replace([string]$terms.who, '[^\p{L}\p{N} .,()-]', '').Trim()
if (-not $who) { $who = 'Claude' }
if ($who.Length -gt 24) { $who = $who.Substring(0, 24) }

[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Bratbot  |  Driving'
$form.FormBorderStyle = 'FixedDialog'
$form.StartPosition = 'CenterScreen'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.KeyPreview = $true
$form.AutoScaleMode = 'Dpi'
$form.Font = New-Object System.Drawing.Font('Segoe UI', 11)
$form.ClientSize = New-Object System.Drawing.Size(520, 330)
function Add-Item ($kind, $caption, $x, $y, $width, $height) {
    $item = New-Object "System.Windows.Forms.$kind"
    $item.SetBounds($x, $y, $width, $height)
    $item.Text = $caption
    $form.Controls.Add($item)
    return $item
}
$title = Add-Item Label "$who asks to drive Bratbot" 24 18 472 34
$title.Font = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Bold)
$body = Add-Item Label ("Allow this only if you are beside the robot and can reach its AUTO button.`r`n`r`n" +
    "Clear, level floor. No stairs, people, pets or cables nearby. Each move lasts a second at most. " +
    "On its dock it can only go forward, until you say it is clear. " +
    "A stop travels through the cloud and can arrive late.") 24 62 472 184
$allow = Add-Item Button "Allow for $minutes minutes" 24 254 300 52
$refuse = Add-Item Button 'No' 340 254 156 52
$halt = Add-Item Button 'STOP' 24 96 472 210
$halt.Visible = $false
$halt.FlatStyle = 'Flat'
$halt.BackColor = [System.Drawing.Color]::FromArgb(196, 30, 30)
$halt.ForeColor = [System.Drawing.Color]::White
$halt.Font = New-Object System.Drawing.Font('Segoe UI', 44, [System.Drawing.FontStyle]::Bold)
# A click or key meant for another program as this opens must never count as an answer.
$allow.Enabled = $false
$refuse.Enabled = $false

$script:allowed = $false
$script:left = $moves
$script:last = ''
$opened = [Diagnostics.Stopwatch]::StartNew()
$driving = New-Object Diagnostics.Stopwatch
$script:incoming = $parent.ReadLineAsync()
function Send ([string]$word) { try { [Console]::Out.WriteLine($word); [Console]::Out.Flush() } catch { } }
function Stop-Driving { $form.Close() }

$allow.Add_Click({
    $script:allowed = $true
    $driving.Start()
    $title.Text = "$who can drive"
    $allow.Visible = $false
    $refuse.Visible = $false
    $halt.Visible = $true
    $null = $halt.Focus()
    Send 'allowed'
})
$refuse.Add_Click({ Stop-Driving })
$halt.Add_Click({ Stop-Driving })
$form.Add_KeyDown({
    if ($script:allowed -or $_.KeyCode -eq 'Escape') { $_.SuppressKeyPress = $true; Stop-Driving }
})
$form.Add_FormClosing({ Send 'stopped' })
$tick = New-Object System.Windows.Forms.Timer
$tick.Interval = 150
$tick.Add_Tick({
    if ($script:incoming.IsCompleted) {
        # The parent went away, or it has news about the last move.
        if ($script:incoming.IsFaulted -or $null -eq $script:incoming.Result) { Stop-Driving; return }
        try {
            $news = ConvertFrom-Json -InputObject $script:incoming.Result
            $script:left = [int]$news.left
            $script:last = [regex]::Replace([string]$news.last, '[^a-z ]', '')
        } catch { }
        $script:incoming = $parent.ReadLineAsync()
    }
    if (-not $script:allowed) {
        if (-not $allow.Enabled -and $opened.ElapsedMilliseconds -gt 1200) { $allow.Enabled = $refuse.Enabled = $true }
        if ($opened.Elapsed.TotalMinutes -ge 3) { Stop-Driving }
        return
    }
    $rest = [TimeSpan]::FromMinutes($minutes) - $driving.Elapsed
    if ($rest.TotalSeconds -le 0) { Stop-Driving; return }
    $body.SetBounds(24, 56, 472, 34)
    $body.Text = '{0}:{1:00} left   |   {2} moves left{3}' -f [int][Math]::Floor($rest.TotalMinutes), $rest.Seconds, $script:left,
        $(if ($script:last) { "   |   last: $($script:last)" } else { '' })
    Send 'beat'
})
$form.Add_Shown({
    $form.WindowState = 'Normal'
    $form.Show()
    $form.Activate()
    [System.Media.SystemSounds]::Exclamation.Play()
    Send 'asking'
    $tick.Start()
})
try { $null = $form.ShowDialog() } finally { $tick.Dispose(); $form.Dispose() }
exit 0

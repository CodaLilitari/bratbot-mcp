# Shows which web service can reach Bratbot. Closing it ends the visit.
# It never contacts the robot. Its parent sends what to show, one line at a time, and reads
# code, forget and closed from it.
param([switch]$Check)
$ErrorActionPreference = 'Stop'
if (-not [Console]::IsOutputRedirected -or -not [Console]::IsInputRedirected) { exit 3 }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$parent = New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding($false)))
if (-not $Check -and $parent.ReadLine() -ne 'Bratbot-remote-window-v1') { exit 3 }

[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Bratbot  |  Shared with Claude'
$form.FormBorderStyle = 'FixedSingle'
$form.StartPosition = 'CenterScreen'
$form.MaximizeBox = $false
$form.AutoScaleMode = 'Dpi'
$form.Font = New-Object System.Drawing.Font('Segoe UI', 11)
$form.ClientSize = New-Object System.Drawing.Size(560, 396)
function Add-Item ($kind, $caption, $x, $y, $width, $height) {
    $item = New-Object "System.Windows.Forms.$kind"
    $item.SetBounds($x, $y, $width, $height)
    $item.Text = $caption
    $form.Controls.Add($item)
    return $item
}
$title = Add-Item Label 'Starting' 24 18 512 34
$title.Font = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Bold)
$note = Add-Item Label '' 24 56 512 48
$where = Add-Item Label 'Address for the connector in Claude' 24 112 512 24
$address = Add-Item TextBox '' 24 138 400 30
$address.ReadOnly = $true
$copy = Add-Item Button 'Copy' 436 136 100 34
$copy.Enabled = $false
$codeLabel = Add-Item Label '' 24 186 512 24
$code = Add-Item Label '' 24 212 300 54
$code.Font = New-Object System.Drawing.Font('Consolas', 28, [System.Drawing.FontStyle]::Bold)
$unpair = Add-Item Button 'Unpair' 24 216 140 40
$unpair.Visible = $false
$fresh = Add-Item Button 'New code' 396 216 140 40
$fresh.Enabled = $false
$page = Add-Item Button 'Open the Tailscale page' 24 216 512 40
$page.Visible = $false
$used = Add-Item Label '' 24 278 512 24
$off = Add-Item Button 'Turn off' 24 322 512 50
$off.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
$visit = Add-Item Button 'Open visit for 15 min' 24 322 258 50
$visit.Visible = $false
$visit.Enabled = $false

$script:link = ''
$script:incoming = $parent.ReadLineAsync()
function Send ([string]$word) { try { [Console]::Out.WriteLine($word); [Console]::Out.Flush() } catch { } }
function Show-News ($news) {
    $on = $news.state -eq 'on'
    if ($news.chatGPT) {
        $form.Text = 'Bratbot  |  ChatGPT'
        $where.Text = 'Server URL for the ChatGPT plugin'
        $visit.Visible = -not $news.live
        $visit.Enabled = $on -and $news.paired -and [bool]$news.stamp -and -not $news.code -and -not $news.live
        if (-not $news.live) { $off.SetBounds(292, 322, 244, 50) }
        else { $off.SetBounds(24, 322, 512, 50) }
    }
    $title.Text = switch ($news.state) {
        'on' {
            if (-not $news.chatGPT) { 'Shared with Claude on the web' }
            elseif ($news.live) { 'Live visit with ChatGPT' }
            else { 'ChatGPT  |  Test only' }
        }
        'waiting' { 'Waiting for Tailscale' }
        'off' { 'Not shared' }
        default { 'Starting' }
    }
    $note.Text = [string]$news.note
    $address.Text = [string]$news.address
    $copy.Enabled = [bool]$news.address
    $script:link = if ([string]$news.link -match '^https://login\.tailscale\.com/') { [string]$news.link } else { '' }
    $page.Visible = [bool]$script:link
    $digits = if ([string]$news.code -match '^\d{8}$') { [string]$news.code } else { '' }
    $code.Text = if ($digits) { $digits.Substring(0, 4) + ' ' + $digits.Substring(4) } else { '' }
    $codeLabel.Text = if ($digits) { 'Pairing code. Works once, for ten minutes.' }
        elseif (-not $on) { '' }
        elseif ($news.chatGPT -and $news.live) { 'Close this window to end the visit.' }
        elseif ($news.chatGPT -and $news.stamp) { "Paired  |  Postcard $($news.stamp)" }
        elseif ($news.chatGPT -and $news.paired) { 'Paired. Ask ChatGPT to call bratbot_postcard.' }
        elseif ($news.paired) { "Paired since $($news.since). Pairing again replaces it." }
        else { 'Not paired. Press New code.' }
    $fresh.Visible = -not $script:link -and -not $news.live -and -not $news.stamp
    $fresh.Enabled = $on
    $unpair.Visible = $on -and [bool]$news.paired -and -not $digits -and -not $news.live
    $used.Text = if ($news.used) { "Last used $($news.used)" } else { '' }
}
if ($Check) {
    # Build the real controls off screen. There is no connection or button input.
    try {
        Show-News ([pscustomobject]@{state='on'; chatGPT=$true; paired=$true})
        if ($visit.Enabled -or $form.Text -notmatch 'ChatGPT') { exit 4 }
        Show-News ([pscustomobject]@{state='on'; chatGPT=$true; paired=$true; stamp='abcdef'})
        if (-not $visit.Enabled -or $off.Width -ne 244) { exit 5 }
        Show-News ([pscustomobject]@{state='on'; chatGPT=$true; paired=$true; stamp='abcdef'; live=$true})
        if ($visit.Enabled -or $off.Width -ne 512) { exit 6 }
    } finally { $form.Dispose(); $parent.Dispose() }
    exit 0
}
$copy.Add_Click({ try { [System.Windows.Forms.Clipboard]::SetText($address.Text); $copy.Text = 'Copied' } catch { } })
$fresh.Add_Click({ Send 'code' })
$visit.Add_Click({ $visit.Enabled = $false; Send 'visit' })
$unpair.Add_Click({ Send 'forget' })
$page.Add_Click({ if ($script:link) { Start-Process $script:link } })
$off.Add_Click({ $form.Close() })
$form.Add_FormClosing({ Send 'closed' })
$tick = New-Object System.Windows.Forms.Timer
$tick.Interval = 150
$tick.Add_Tick({
    while ($script:incoming.IsCompleted) {
        if ($script:incoming.IsFaulted -or $null -eq $script:incoming.Result) { $form.Close(); return }
        try { Show-News (ConvertFrom-Json -InputObject $script:incoming.Result) } catch { }
        $script:incoming = $parent.ReadLineAsync()
    }
})
$form.Add_Shown({
    $form.WindowState = 'Normal'
    $form.Show()
    $form.Activate()
    $tick.Start()
})
try { $null = $form.ShowDialog() } finally { $tick.Dispose(); $form.Dispose() }
exit 0

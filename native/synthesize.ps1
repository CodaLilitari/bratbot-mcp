$ErrorActionPreference = 'Stop'
$synth = $pcm = $null
try {
    Add-Type -AssemblyName System.Speech
    $inputStream = [Console]::OpenStandardInput()
    $reader = [IO.StreamReader]::new($inputStream, [Text.UTF8Encoding]::new($false, $true), $false)
    $buffer = [char[]]::new(241)
    $count = $reader.ReadBlock($buffer, 0, $buffer.Length)
    $text = [string]::new($buffer, 0, $count)
    if ($count -gt 240 -or $text -notmatch '[\p{L}\p{N}]' -or $text -match '[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]') { exit 1 }

    $pcm = [IO.MemoryStream]::new()
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(24000, 'Sixteen', 'Mono')
    $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $synth.SelectVoice('Microsoft Zira Desktop')
    if ($synth.Voice.Name -ne 'Microsoft Zira Desktop' -or $synth.Voice.Culture.Name -ne 'en-US') { exit 1 }
    $synth.SetOutputToAudioStream($pcm, $format)
    $synth.Speak($text)
    $synth.SetOutputToNull()
    if ($pcm.Length -gt 480000) { exit 2 }
    $pcm.WriteTo([Console]::OpenStandardOutput())
} catch {
    exit 1
} finally {
    if ($null -ne $synth) { $synth.Dispose() }
    if ($null -ne $pcm) { $pcm.Dispose() }
}

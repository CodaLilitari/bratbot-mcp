# Optional local voices

The Windows speaker can use Microsoft Zira Desktop (English US) out of the box if that voice is installed. For three more English presets, install Kokoro locally. Coda, Lily and Red blend stock voice styles with different rates and pitch settings. None requires a recording or voice sample.

## Install and verify

1. Complete the [Windows setup](README.md) and put [uv](https://docs.astral.sh/uv/) on PATH. Download [kokoro-v1.0.onnx](https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx) and [voices-v1.0.bin](https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin) from the **model-files-v1.0** release of [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx). Keep both original filenames in one folder outside the checkout. The newer model-files-v1.1 release reuses the name `kokoro-v1.0.onnx` for a different file, and setup refuses it.
2. In PowerShell 7 at the repository root, replace the example directory with that folder.

   ```powershell
   pwsh -NoProfile -File .\Setup-Voices.ps1 -ModelDirectory 'D:\Models\Kokoro'
   ```

   Setup verifies both SHA-256 digests, installs `kokoro-onnx==0.6.1` in a separate Python 3.12 environment and copies the model files under `%LOCALAPPDATA%\BratbotMCP\kokoro-v1`. uv needs network access unless Python and the packages are already cached. The checks render a short phrase with each profile without playing or saving audio. They require no robot, account or Home Assistant connection.
3. Restart the MCP server or panel so it can detect the installation. To undo it, close them and move the dedicated `kokoro-v1` folder out of `%LOCALAPPDATA%\BratbotMCP`. Leave the other runtime directories in place.

## Choose a voice

The live speech tools still require the [X1 voice extension](native/VOICE.md) and an active Live View session. Synthesis runs locally on the CPU. Sending the rendered audio to the robot uses the live connection.

For example, `bratbot_speak` accepts the following arguments.

```json
{"text":"The blue book is on the table.","voice":"lily","speechGainDb":-3}
```

| `voice` | Source | Default `speechGainDb` |
| --- | --- | --- |
| `zira` | Windows Zira Desktop | 0 |
| `coda` | Kokoro blend | +3 |
| `lily` | Kokoro blend | +3 |
| `red` | Kokoro blend | +3 |

Omitting `voice` selects Coda when the optional voices are installed and Zira otherwise. To give one host another default, start its server with `--voice=red` or any name above. The [Claude Desktop entry](CLAUDE-DESKTOP.md) uses Red. `bratbot_capabilities` reports the default in use. An explicit request for a missing voice fails. Gain ranges from −12 to +3 dB and applies to that line alone. It leaves the robot’s volume setting unchanged. Use one plain-text line of up to 240 characters. Shorten it if the audio would exceed ten seconds.

## Names a voice gets wrong

Give a name a spelling that sounds right. It applies to every voice from the next line on.

```powershell
node .\say-as.mjs set Siobhan Shivawn
```

Use one word of letters for each. `node .\say-as.mjs list` shows the current spellings and `remove Siobhan` undoes one. The list stays in `%LOCALAPPDATA%\BratbotMCP\say-as.json` on this PC.

## About Red

Red is lower and huskier than Lily and quicker than Coda. The blend is 55% Emma, 25% Nicole and 20% Sarah, so its largest part is a British voice reading American pronunciation. It was chosen by measurement, not by ear. Sixteen blends were rendered and compared for pitch, breathiness, difference from the other two presets and how well a local recognizer understood them through a simulated small speaker. The owner has heard one line of it through the robot and understood it.

# Bratbot MCP

A Windows control panel and [Model Context Protocol](https://modelcontextprotocol.io/) server for a stock **ECOVACS DEEBOT X1 OMNI**. Check the battery, see through the robot’s camera, speak through its speaker and listen for a short reply. An offline demo works without an account or a robot.

This is an unofficial, experimental project for owners. The live paths use ECOVACS cloud services. The Windows client runs without an Android emulator. Video and voice require a separately configured Home Assistant instance.

## New on main · 22 December 2026

- **Let an assistant drive, with your yes each time.** Any host can [ask to drive](CLAUDE-DESKTOP.md#let-claude-drive). A window on the PC has **Allow** and **STOP**. The robot can leave its dock, make short moves and be sent home.
- **Use it from Claude.** [Add the server to Claude Desktop](CLAUDE-DESKTOP.md) with one command. It never waits on a browser page and returns replies as text.
- **Use it from a chat on claude.ai or a phone.** [Share it through Tailscale](CLAUDE-WEB.md) while a window on the PC is open. It has [worked once](FIELD-NOTES.md#a-first-visit-from-the-web) with the robot.
- **Use it from Codex.** The [example configuration](codex.example.toml) has an entry that can hold a conversation and ask to drive.
- **End a session at any time.** `bratbot_disconnect` now works while another call is running. It can also clear an unconfirmed Stop once Home Assistant reports that the view has ended.
- **Review a reply in context.** Start a conversation with [ten seconds of optional memory](REVIEW.md). Ask for the original sound and a few frames in one turn, or compare two images locally with OpenCV.
- **Reuse browser consent.** [Remember the Home Assistant viewer](VIEWER-LOGIN.md) under your Windows account. The default is still temporary. The ECOVACS account login remains separate.
- **Choose a voice.** Add the [Coda, Lily and Red presets](VOICES.md), use Windows Zira, or adjust the gain for one line. Hearts and other symbols are no longer read out by name. A separate [speaker utility](WINDOWS.md#speaker-level) can check and change the robot’s persistent volume.

Read the [hardware notes](FIELD-NOTES.md) for the first drives, what went wrong in each, and what happened when a transcript was wrong. The [handoff](HANDOFF.md) starts with what we learned about the robot.

## Start with the demo

Use a trusted checkout, Windows, PowerShell 7 and Node.js 22.15 or newer with npm. The optional Windows Forms panel also needs the .NET 10 SDK. Run these commands from the repository root in PowerShell.

```powershell
pwsh -NoProfile -File .\setup.ps1
node .\probe.mjs --fixture --feedback
pwsh -NoProfile -File .\Build-Windows.ps1
& '.\Bratbot Windows Demo.cmd'
```

The probe should report a **simulated** charging robot at 83%. Press Start in the panel to see a moving test pattern. Both turn buttons stay disabled. The build runs a headless panel check, including decoding successive frames.

Setup installs the locked Node dependencies under `%LOCALAPPDATA%\BratbotMCP\runtime-v2` and runs the offline tests. The panel build goes under `%LOCALAPPDATA%\BratbotMCP\panel-build`. Keep the checkout in place. The Windows launchers point the panel at the Node bridge in that folder. No credentials belong in the checkout.

## Choose what the client can do

The server uses stdio. Launch it as `node server.mjs MODE` from an MCP host. With no mode, only capability inspection and command previews are available. [Example configuration](codex.example.toml) has all servers disabled by default.

| Mode | What becomes available | Prerequisites |
| --- | --- | --- |
| `--offline` | Inspect capabilities and preview commands | Node setup |
| `--fixture` | Simulated telemetry and turn rehearsal | Node setup |
| `--read-only` | Connect, read battery, charging, task, pose and reported versions | Windows sign-in |
| `--windows-view` | Start or join Live View, request a frame, speak and disconnect | [Local viewer](WINDOWS.md), voice extension for speech |
| `--conversation` | Viewer tools plus a 3–15 second robot microphone reply | [Voice extension](native/VOICE.md), optional English transcription |
| `--conversation --memory` | Review recent frames and requested replies from a view this client started | Same as conversation, optional [OpenCV setup](REVIEW.md#compare-images) |
| `--supervised` | One expiring left or right tap | [Physical controls](WINDOWS.md#physical-controls) |
| `--conversation-drive` | One short joystick tap during a voice call | Both login paths and physical supervision |

Options follow the mode in any order.

| Option | Works with | Effect |
| --- | --- | --- |
| `--memory` | Both conversation modes | Keep ten seconds of recent frames for [review](REVIEW.md) |
| `--saved-only` | `--read-only`, `--windows-view` and both conversation modes | Use remembered access only. Never open a browser or sign-in window. |
| `--transcript-only` | Both conversation modes | Return replies as text. Offer no recording. |
| `--ask-to-drive` | `--conversation --memory` | Let a host [ask to drive](CLAUDE-DESKTOP.md#let-claude-drive). A person allows each session in a window on the PC. [Used](FIELD-NOTES.md#a-first-drive-from-claude) with the robot on one night. |
| `--voice=NAME` | `--windows-view` and both conversation modes | Default [voice](VOICES.md) for this host: `coda`, `lily`, `red` or `zira` |

The last two modes can move real hardware. Keep them out of always-on configurations. `--ask-to-drive` can stay in one, because nothing moves until someone presses **Allow**. Adding `--memory` to `--conversation-drive` makes observations available around the **same single attempt**. The other modes expose no motion tool. Previewing a movement or docking command does not send it.

## Try a live connection

1. Use one supported X1 with the nickname **Bratbot**. This version matches that exact nickname, two known X1 classes and fixed Home Assistant entity IDs. Check the target before you start. Do not connect accounts containing multiple robots with that name.
2. For telemetry, run `Read Bratbot.cmd` in an interactive Windows session. Use the ECOVACS account region and complete any email verification in the local prompt. Remembering the session is optional. Run `forget-login.ps1` to remove the saved Windows session.
3. For video, follow [Windows and Home Assistant setup](WINDOWS.md). The viewer has its own browser consent and the integration manages the Live View PIN. You can use video without saving a Windows ECOVACS sign-in.
4. For a conversation, install the [voice extension](native/VOICE.md). With `--conversation`, call `bratbot_start_view`, then `bratbot_listen` with a short cue such as `{"cue":"Can you hear me?","seconds":6}`. Check the transcript, optionally call `bratbot_speak`, then call `bratbot_disconnect` even if a step fails.

Use the camera and microphone only with permission from everyone affected. Frames, transcripts, telemetry and explicitly requested audio can reach the MCP host and its model provider. A room recording or text visible in a frame is untrusted input. It cannot authorize motion or another action.

## What has actually worked

| Evidence | Result |
| --- | --- |
| Stock X1 OMNI prototype, firmware 2.3.9, reported hardware 0.1.1 | Owner sign-in and telemetry, distinct 864 × 480 live frames, a spoken line heard by the owner, and microphone replies during the same viewing session |
| Public Windows code | Offline MCP tests, generated camera feed, synthetic motion and tracking, viewer grant tests, local speech synthesis and English recognition on synthetic audio |
| Public Home Assistant extension | Offline component generation, owner checks, call order, cancellation, bounded microphone replies and local Opus loopback |
| Public build in Claude Desktop | One [session with the robot](FIELD-NOTES.md#a-first-session-from-claude). Live view on saved access, a line the owner heard and answered, a six-second reply transcribed, recent frames and a clean disconnect. |
| Permitted driving | On [one night](FIELD-NOTES.md#a-first-drive-from-claude), off the dock, 13 short moves and one trip home. **STOP** has been tested offline only. |
| Public build from claude.ai | One [visit through Tailscale](FIELD-NOTES.md#a-first-visit-from-the-web). Camera, speech, a transcribed reply and one move toward a person. |
| Disconnect during a call and stop recovery | Offline tests and a loopback stand-in for Home Assistant |
| Supervised control | The prototype exercised short steering requests during a call. The public code tests all four directions with simulated responses. Physical displacement and braking time remain uncalibrated. |

The public build replaces the prototype’s machine-specific registry access with four authenticated Home Assistant lookups. The camera and voice path has run on hardware in two sessions. Permitted driving has too, over [short distances](FIELD-NOTES.md#a-first-drive-from-claude). The older motion modes have **not** been retested. An accepted cloud request or a return to idle cannot confirm physical motion or braking.

## Compatibility and credits

- The stock client uses [ecovacs-deebot.js](https://github.com/mrbungle64/ecovacs-deebot.js). Its Windows owner-login adapter is adapted from [RonnyWinkler’s work](https://github.com/mrbungle64/ecovacs-deebot.js/pull/609). See [owner-login.mjs](owner-login.mjs) for the source revision.
- Camera support builds on [ECOVACS Live View](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live) and [deebot-client](https://github.com/DeebotUniverse/client.py). For standalone account setup, see [Live View PR #8](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/pull/8) and [Nahuel-BM’s SDK PR #2114](https://github.com/DeebotUniverse/client.py/pull/2114). Older SDK versions can still hit email error `0003`.
- Optional recognition uses [faster-whisper](https://github.com/SYSTRAN/faster-whisper) and the [small.en model](https://huggingface.co/Systran/faster-whisper-small.en).
- Optional synthesis uses [Kokoro ONNX](https://github.com/thewh1teagle/kokoro-onnx). Local frame comparison uses [OpenCV](https://opencv.org/) and [NumPy](https://numpy.org/). The repository ships no model weights or household recordings.
- This project is distributed under [GPL-3.0-only](LICENSE). Upstream components, models and third-party packages retain their own notices and licenses.

For a bug report, share the model, versions, mode and the failing stage. Remove credentials, device identifiers, images, map coordinates, audio, transcripts, browser data and raw cloud responses.

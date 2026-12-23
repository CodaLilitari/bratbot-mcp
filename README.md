# Bratbot MCP

A Windows control panel and [Model Context Protocol](https://modelcontextprotocol.io/) server for a stock **ECOVACS DEEBOT X1 OMNI**. Check the battery, see through the robot’s camera, speak through its speaker and listen for a short reply. An offline demo works without an account or a robot.

This is an unofficial, experimental project for owners. The live paths use ECOVACS cloud services. The Windows client runs without an Android emulator. Video and voice require a separately configured Home Assistant instance.

## Choose your chat

| Where you chat | How to connect | Who can open the camera |
| --- | --- | --- |
| [ChatGPT](CHATGPT.md) | Private MCP plugin and **Share Bratbot with ChatGPT.cmd** | The first chat to receive the test postcard, after you match its stamp and open a 15-minute visit on the PC |
| [Claude Desktop](CLAUDE-DESKTOP.md) | Local MCP server on the Windows PC. No public address needed. | Chats that can use the local server. Driving is off unless installed with `--drive`. |
| [Claude on the web or phone](CLAUDE-WEB.md) | Custom connector and **Share Bratbot with Claude.cmd** | Any chat on the paired account with the connector enabled while sharing is on |

The two web launchers use [Tailscale Funnel](https://tailscale.com/kb/1223/funnel). Run only one controller at a time. Keep tool confirmations on and get permission from everyone in the room. **Allow** on the PC grants a driving session of up to ten minutes or 30 moves, whichever comes first. It does not prompt again for each tap.

New owner? [Start with the offline demo](#start-with-the-demo), then follow your host guide above and [try a first visit](#first-visit). The [field notes](FIELD-NOTES.md) describe what happened on one stock X1 OMNI, including automatic returns to the dock.

## Other features

- **Supervise a drive.** The [driving window](CLAUDE-DESKTOP.md#let-claude-drive) has **Allow** and **STOP**. The robot can leave its dock, make short moves and be sent home.
- **Use it from Codex.** The [example configuration](codex.example.toml) has an entry that can hold a conversation and ask to drive.
- **End a session at any time.** `bratbot_disconnect` now works while another call is running. It can also clear an unconfirmed Stop once Home Assistant reports that the view has ended.
- **Review a reply in context.** Start a conversation with [ten seconds of optional memory](REVIEW.md). Ask for the original sound and a few frames in one turn, or compare two images locally with OpenCV.
- **Reuse browser consent.** [Remember the Home Assistant viewer](VIEWER-LOGIN.md) under your Windows account. The default is still temporary. The ECOVACS account login remains separate.
- **Choose a voice.** Add the [Coda, Lily and Red presets](VOICES.md), use Windows Zira, or adjust the gain for one line. Hearts and other symbols are no longer read out by name. A separate [speaker utility](WINDOWS.md#speaker-level) can check and change the robot’s persistent volume.

The [maintainer handoff](HANDOFF.md) covers the implementation and test coverage.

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

## First visit

Use the prompts separately. Start with a tool that never reads the room. In ChatGPT, attach **Bratbot** first. In Claude, enable the intended connector. A paired account alone does not show that the model can call the tools or see pictures.

**ChatGPT link check**

> Use only `bratbot_postcard` once. Report the stamp and what you see on each side of the picture. If the image is missing, say so. Do nothing else.

Match all three details against the PC before opening a visit. The stamp is different from the eight-digit pairing code. Keep the pairing code out of chat.

**Claude link check**

> Call only `bratbot_capabilities`. Report the device, whether a session is open and whether physical writes are enabled. Do not start a view.

Expect `sessionOpen: false` and `physicalWrites: false` on a fresh server. If a session is already open, check who is using it before proceeding.

**Picture and voice on either host**

Once everyone is ready, choose a visible object the model has not been told about. For a picture-only check omit the listen step. For speech, answer aloud as soon as the line ends.

> Use only Bratbot tools, one at a time. Call `bratbot_start_view` once and describe one detail in the picture. If you see a fresh picture and `startedHere` is true, call `bratbot_listen` once with `{"cue":"Can you hear me?","seconds":9}`. Report the transcript or any error. Always finish with `bratbot_disconnect`. No driving or docking.

Compare what the model saw with the room, and check what you heard and what it transcribed. An accepted audio request alone cannot establish that sound reached the speaker. If you are done, choose **Turn off** in the web launcher. Disconnecting the camera alone leaves the sharing window available.

**Optional driving test**

Read the [driving limits](CLAUDE-DESKTOP.md#let-claude-drive) first. Stay beside the robot with a clear, level path away from people, pets, cords and drops. Keep the PC’s **STOP** and the [physical pause button](https://site-static.ecovacs.com/upload/us/file/support/2022/03/25/104538_9521-DEEBOTX1OMNI.pdf#page=14) within reach. A cloud stop can arrive late. A one-move instruction limits what you ask the assistant to do. The permission window can still authorize more moves until closed.

> Use only Bratbot tools, one at a time. Check `bratbot_drive_setup` and call `bratbot_start_view`. If clear, ask me with `bratbot_ask_to_drive`. Only I may press Allow. While waiting, repeat only the permission check. After an allowed result, use `bratbot_look` for a fresh picture. If the path ahead is still clear, call `bratbot_drive` at most once with `{"direction":"forward","holdMs":150}`. Never assert dock clearance, retry a movement, or send the robot home. Report the releases and task state. Finish with `bratbot_disconnect` even if a step fails.

Watch the robot after the tap. It can start returning to the dock by itself after reporting idle. If the result is uncertain, stop and check the robot in person. Choose **Turn off** in the web launcher. Verify the camera has stopped with `node .\viewer-login.mjs check`.

## What has actually worked

| Evidence | Result |
| --- | --- |
| Stock X1 OMNI prototype, firmware 2.3.9, reported hardware 0.1.1 | Owner sign-in and telemetry, distinct 864 × 480 live frames, a spoken line heard by the owner, and microphone replies during the same viewing session |
| Public Windows code | Offline MCP tests, generated camera feed, synthetic motion and tracking, viewer grant tests, local speech synthesis and English recognition on synthetic audio |
| Public Home Assistant extension | Offline component generation, owner checks, call order, cancellation, bounded microphone replies and local Opus loopback |
| Public build in Claude Desktop | One [session with the robot](FIELD-NOTES.md#a-first-session-from-claude). Live view on saved access, a line the owner heard and answered, a six-second reply transcribed, recent frames and a clean disconnect. |
| Permitted driving | On [one night](FIELD-NOTES.md#a-first-drive-from-claude), off the dock, 13 short moves and one trip home. **STOP** has been tested offline only. |
| Public build from claude.ai | One [visit through Tailscale](FIELD-NOTES.md#a-first-visit-from-the-web). Camera, speech, a transcribed reply and one move toward a person. |
| Private ChatGPT plugin | One [visit in an existing chat](FIELD-NOTES.md#a-visit-from-chatgpt). A synthetic image, live view, a spoken line, an owner-confirmed transcript and one 150 ms forward request. The robot returned to charging on its own. |
| Disconnect during a call and stop recovery | Offline tests and a loopback stand-in for Home Assistant |
| Supervised control | The prototype exercised short steering requests during a call. The public code tests all four directions with simulated responses. Physical displacement and braking time remain uncalibrated. |

The client checks four Home Assistant entities through authenticated registry lookups. The supervised trials above were on one robot. The older motion modes have **not** been retested. An accepted cloud request or a return to idle cannot confirm physical motion or braking.

## Compatibility and credits

### Project contributors

The project owner set the goals for the stock X1 OMNI, supervised the robot and checked the spoken exchanges in the room. Three AI collaborators contributed to the project.

| Collaborator | Contribution |
| --- | --- |
| Coda Lilitari (OpenAI Codex) | Windows client, MCP server, Home Assistant voice extension, camera review, local voices and the ChatGPT connector |
| Red (Anthropic Claude) | Claude Desktop and web connectors, the driving permission window, dock controls and supervised field trials |
| Lily (OpenAI ChatGPT) | Tested the private ChatGPT connector in a live conversation, read the synthetic postcard and used video, two-way speech and one supervised forward tap |

### Upstream projects and license

- The stock client uses [ecovacs-deebot.js](https://github.com/mrbungle64/ecovacs-deebot.js). Its Windows owner-login adapter is adapted from [RonnyWinkler’s work](https://github.com/mrbungle64/ecovacs-deebot.js/pull/609). See [owner-login.mjs](owner-login.mjs) for the source revision.
- Camera support builds on [ECOVACS Live View](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live) and [deebot-client](https://github.com/DeebotUniverse/client.py). For standalone account setup, see [Live View PR #8](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/pull/8) and [Nahuel-BM’s SDK PR #2114](https://github.com/DeebotUniverse/client.py/pull/2114). Older SDK versions can still hit email error `0003`.
- Optional recognition uses [faster-whisper](https://github.com/SYSTRAN/faster-whisper) and the [small.en model](https://huggingface.co/Systran/faster-whisper-small.en).
- Optional synthesis uses [Kokoro ONNX](https://github.com/thewh1teagle/kokoro-onnx). Local frame comparison uses [OpenCV](https://opencv.org/) and [NumPy](https://numpy.org/). The repository ships no model weights or household recordings.
- This project is distributed under [GPL-3.0-only](LICENSE). Upstream components, models and third-party packages retain their own notices and licenses.

For a bug report, share the model, versions, mode and the failing stage. Remove credentials, device identifiers, images, map coordinates, audio, transcripts, browser data and raw cloud responses.

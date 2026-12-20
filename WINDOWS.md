# Windows and Home Assistant setup

## Which login do I need?

| Goal | Sign-in |
| --- | --- |
| Demo and simulated readings | None |
| Battery, task and position | ECOVACS owner prompt on Windows |
| Video | ECOVACS account and Live View PIN in the Home Assistant integration, then browser consent on Windows |
| Speaker and short microphone turns | The same viewer, a Home Assistant administrator and the [voice extension](native/VOICE.md) |
| Steering | Saved Windows owner session. Camera-based controls additionally require the viewer. |

The client has no direct LAN mode. ECOVACS cloud availability, account region, verification rules, robot connectivity and battery state all affect the result.

## Local viewer

1. Run Home Assistant under your control. Make its HTTP interface reachable on the PC at **`http://127.0.0.1:18123/`**. For example, with an existing local container, publish the standard HA port as `127.0.0.1:18123:8123`. Use a loopback-only binding. If you use WSL, confirm the address works in a Windows browser. The panel does not install, start or stop Home Assistant.
2. Follow the [Live View setup guide](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/tree/d25e318102c13ed027c15e4842d0c0ebc795dcbc). The target here is `ecovacs_live` 0.8.4. For voice, build a copy using the [voice guide](native/VOICE.md) before installing the integration. Keep a backup outside the HA configuration. For a camera-only setup, no voice extension is needed.
3. In Home Assistant, add **ECOVACS Live View**. Sign in using the account’s region, finish email verification if requested and supply your Live View PIN there. Verify the four entities below are enabled on the same device and integration entry. If the integration generated different IDs, review which physical device they belong to before renaming them.
4. Test Start and Stop in Home Assistant. Verify the picture changes. Close that session before testing speech. The client can join an already active feed but will not speak into it or stop it.
5. Run `Open Bratbot Windows.cmd`, then choose **Start live view**. Review the local browser consent prompt. The client checks the entity registry before accessing video and discards the initial still. **Stop** closes the view. If a stop is unconfirmed, check the device and end Live View in Home Assistant.

| Role | Required entity |
| --- | --- |
| Camera | `camera.bratbot_live_view` |
| Status | `sensor.bratbot_live_view_status` |
| Start | `button.bratbot_start_live_view` |
| Stop | `button.bratbot_stop_live_view` |

**Set up camera** in the panel opens the local integration setup page. The panel keeps its browser authorization in memory for up to ten minutes between sessions and requests revocation when it closes. Use a dedicated local instance you trust. The client is fixed to loopback and does not accept an arbitrary remote server URL through MCP.

### If setup fails

- **Email stage, code 0003.** The released `deebot-client` 18.9.0 does not yet provide the proposed login2 option. [Live View #8](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/pull/8) adopts it when available. [Client #2114](https://github.com/DeebotUniverse/client.py/pull/2114) provides the SDK change. The release and PR are separate. This repository does not install a development SDK over Home Assistant’s packages.
- **Account rejected before email.** Verify the country and account in the official app. Code `1010` alone cannot establish why a sign-in failed. The Live View PIN belongs in the camera setup field.
- **Dependency conflict during installation.** Live View 0.8.4 pins aiortc 1.15.0. Some Home Assistant releases use an incompatible PyAV version. See [Live View #5](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/pull/5) and [#7](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/pull/7). Use a compatible integration build and leave the running HA environment’s dependencies intact. The optional voice generator rejects changes to either of the two files it edits.
- **No fresh picture.** Check battery and connectivity first, then test the camera in HA. A registered camera, cached JPEG or HTTP success alone cannot show that the feed is live.

## Speech and listening

Windows speech uses Microsoft Zira Desktop (English). The [voice extension](native/VOICE.md) handles the call at the robot. The client never uses the PC microphone. `Speak through Bratbot.cmd` opens a prompt for one short line, starts an owned view and attempts to close it after speaking.

For local English transcription, install [uv](https://docs.astral.sh/uv/) and run the optional setup. It creates a Python 3.12 environment under the public client’s data directory and downloads a pinned model into your Hugging Face cache (about 484 MB for the weights). The setup requires internet access. Recognition after setup runs locally.

```powershell
pwsh -NoProfile -File .\Setup-Speech.ps1
```

Open an interactive `--conversation` server for the following sequence.

| Tool | Example input | Behavior |
| --- | --- | --- |
| `bratbot_camera_status` | `{}` | Checks local service availability. Registration is checked at authorization. |
| `bratbot_start_view` | `{}` | Opens browser consent and returns a fresh frame. Check `startedHere`. |
| `bratbot_look` | `{}` | Returns another frame from an active feed. |
| `bratbot_speak` | `{"text":"Hello. Can you hear me?"}` | Sends one line of up to 240 characters and ten seconds. |
| `bratbot_listen` | `{"seconds":6}` | Listens for one short reply. Optional `cue` speaks first. |
| `bratbot_disconnect` | `{}` | Releases this viewer and requests Stop for a session it started. |

The reply normally contains text and status. Audio is included only with `includeAudio: true`. Without the local recognizer, a received clip can report `recognition: unavailable`. Each turn attempts to end its own call. An unconfirmed result should be checked in the app before another attempt.

## Physical controls

Start with the offline rehearsal in `--fixture`. Only try physical controls while beside the robot, on clear level floor away from edges, people, pets and cables. Stay within reach of the physical pause control. Network delays can make a short tap travel farther than expected. Never rely on the cloud, a single frame or an idle status to prove the robot has stopped.

The live implementation is specific to X1 OMNI classes `1b23du` and `1vxt52`, reported firmware `2.3.9`, hardware `0.1.1`, and the North American MQTT reports endpoint. The Windows owner adapter does not handle China-region sign-ins. Motion requires verified TLS. If the broker needs the vendor CA, an owner-supplied public certificate at `%LOCALAPPDATA%\BratbotMCP\vendor-public.pem` must match the pinned fingerprint in `x1-portal.mjs`. No certificate ships with the project. If the reports connection fails, leave motion off.

- The panel requires an explicit supervision check and permits one left or right tap. The separate **Bratbot In Sight** launcher relies on direct visual supervision and opens no camera.
- `--supervised` requires an absolute expiry in Unix milliseconds as the next argument, at most 60 seconds ahead. It exposes one `bratbot_turn` attempt. The default is 150 ms. The other preset is 300 ms.
- `--conversation-drive` is experimental. It checks ownership of the view, recent frames, active call progress and a fresh hardware preflight for a single 150 ms tap. The audio cannot grant permission. Simultaneous physical movement remains unverified.
- The preflight checks for at least 25% battery, off-dock and idle state, expected device responses and a live reports channel. A clear preflight does not establish a clear floor. The controller schedules separate release messages and never resends a direction. Shutdown, network trouble or power loss can prevent delivery.

## Offline validation

```powershell
$env:BRATBOT_TEST_SPEECH = '1'  # only after optional speech setup
node --test
pwsh -NoProfile -File .\Build-Windows.ps1
python -I -B .\native\test_ha_speech.py
```

The default Node test run skips the installed-voice and recognition checks unless the variable is set. The Python generator test uses synthetic input by default. See the [voice guide](native/VOICE.md) for its additional integration and media tests. The explicit live checks in `native/verify-view.mjs` and `native/verify-speech.mjs` are outside the automated suite.

## Data and cleanup

The optional Windows remember-me setting saves an SDK session protected for the current Windows user. Other software running as that user could access it. Close clients and run `pwsh -NoProfile -File .\forget-login.ps1` to forget the local session. This leaves your separate Home Assistant configuration, including its saved account settings, unchanged. Protect HA backups. Keep screenshots, call recordings and raw diagnostics out of public issues.

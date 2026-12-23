# Use Bratbot from Claude

Add this local server to Claude Desktop on the PC that runs Home Assistant. Claude can then start the robot’s camera, look at a frame, say a line through the speaker and read a transcript of a short reply. The entry cannot move the robot unless you [add driving](#let-claude-drive).

Chats on claude.ai cannot see local tools. For those, [share Bratbot through Tailscale](CLAUDE-WEB.md). On Windows, ordinary chats in the desktop app [may not see them either](https://github.com/anthropics/claude-code/issues/116047).

This has worked once with the robot, asked from a phone chat linked to the PC. The [field notes](FIELD-NOTES.md#a-first-session-from-claude) say what was and was not checked.

## Prepare the PC once

Run [Windows setup](README.md#start-with-the-demo) through `setup.ps1`, then configure [Home Assistant](WINDOWS.md#local-viewer). Check that all four entity IDs point to the intended X1. For speech and listening, also install the [voice extension](native/VOICE.md). Run these commands from the project folder in PowerShell. Skip the last one for camera-only use.

```powershell
node .\viewer-login.mjs remember
node .\viewer-login.mjs check
pwsh -NoProfile -File .\Setup-Speech.ps1
```

| Step | Why Claude needs it |
| --- | --- |
| [Remembered viewer access](VIEWER-LOGIN.md) | A chat may come from another room or from a phone. Nobody would be at the PC to approve the browser page. |
| English transcripts | [Claude’s tool results](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) take text, images and documents. They do not take sound. |

## Add the server

1. Quit Claude from its tray icon. Closing the window leaves it running.
2. Run `node .\claude-config.mjs install`. Add `--status` for a second server with battery, dock and task readings. That one also needs a remembered ECOVACS sign-in from `Read Bratbot.cmd`.
3. Open Claude. **Settings → Desktop app → Manage**, next to Extensions, should list `bratbot` under Local MCP servers. Older versions list it under **Settings → Developer**.
4. Use the [Claude link check](README.md#first-visit). Expect `physicalWrites` false, `browserSignIn` false and `audioReplies` false. The last value means the chat gets a transcript instead of a recording. The robot’s microphone still works during an authorized listen call.

Run `node .\claude-config.mjs` without an action to see the entry, the file Claude reads, what is set up now and what is missing. Use `remove` to take both entries out.

Claude has kept this file in several places. Store versions from late 2026 [use `%LOCALAPPDATA%\Claude-Data`](https://github.com/TGoodhew/GPIB-MCP/issues/175) and ignore the older ones. The command looks there first. It also names the other tools in the file it found. If Claude shows a local tool that is missing from that list, Claude reads another file. Pass that one with `--config PATH`.

The command changes only its own entries. It keeps the previous file next to the original with `.previous` added to the name. That copy can hold keys from your other servers, so protect it the same way. Some owners report that Claude Desktop [rewrote this file](https://github.com/anthropics/claude-code/issues/34359). If Bratbot disappears, quit Claude and run `install` again.

## What the entry starts

| Option | Effect |
| --- | --- |
| `--conversation` | Camera, speaker and short microphone replies. No motion tools. |
| `--memory` | [Ten seconds of recent frames](REVIEW.md) from a view this server started |
| `--saved-only` | Never opens a browser or sign-in window. Missing access is reported at once. |
| `--transcript-only` | Replies come back as text. No tool offers a recording. |
| `--voice=red` | Claude speaks in the [Red preset](VOICES.md) when the optional voices are installed, otherwise in Windows Zira. |

The helper cannot write `--supervised` or `--conversation-drive`. Keep both out of the file.

## A first conversation

1. Start Home Assistant. Then ask Claude to start Bratbot’s camera and describe the picture. Check that `startedHere` is true. A view someone else started can be watched, but not used for speech.
2. Ask Claude to say a line and listen, for example with `{"cue":"Can you hear me?","seconds":6}`.
3. For recent pictures, ask for one to three frames. Three arrived as pictures. A larger reply can arrive as a file.
4. Ask Claude to disconnect. This works while another call is running. The view also closes after 90 seconds without a request.

## Let Claude drive

Driving is off until you add it. It has driven a stock X1 OMNI off its dock and sent it home [once](FIELD-NOTES.md#a-first-drive-from-claude). **STOP** has only been tested with a pretend robot.

1. Check the [robot name and account](README.md#try-a-live-connection). Run `Read Bratbot.cmd` once and choose to remember the ECOVACS sign-in. Steering uses it. Some PCs also need the [report certificate](WINDOWS.md#physical-controls).
2. Quit Claude, run `node .\claude-config.mjs install --drive` and open Claude again. A later `install` without `--drive` turns driving off.
3. Clear the floor in front of the robot. It should be level and away from stairs, people, pets and cables. Stay beside it with its AUTO button in reach. It can start on its dock.
4. Ask Claude to start the camera, look, and then ask to drive. A window on the PC shows who is asking. Press **Allow** only if you are beside the robot. If `bratbot_ask_to_drive` returns `waiting`, Claude can call that same permission check again. Wait for `allowed` and a fresh picture before any tap.
5. From the dock it can only go forward, in short moves. Tell Claude when it is clear of the station. Turning and backing up stay off until then.
6. Press **STOP** whenever you want. Closing the window does the same, and so does any key while the window has focus.

| Limit | Value |
| --- | --- |
| One permission | Ten minutes and 30 moves |
| One move | One button press of 150 or 300 ms. Presses of 600 and 1,000 ms work after the robot has answered a shorter one. The distance is not calibrated. |
| Before each move | A picture under a second old, an open window, at least 25% battery, idle and no fault. On the dock, forward only. |
| Going home by itself | The robot can start back to its station some 15 seconds after it leaves its charging contacts. The next call only cancels that and shows new pictures. Not below 25% battery. |
| Sending it home | `bratbot_send_home` lets the robot drive itself back. **STOP** ends the trip, even after the call has returned. |
| After each move | A release at the requested time and a second one at 600 ms, or 300 ms after a longer one |
| The permission ends | STOP, the time limit, a disconnect, a window that stops responding, or a release the cloud did not answer |

No Bratbot tool can press **Allow**. Do not let an assistant that controls this PC’s screen press it either. Allow one host at a time. The Store app can [redirect files that its tools create](https://github.com/TGoodhew/GPIB-MCP/issues/175), so the lock against overlapping taps may not be shared with another host.

A stop travels through the ECOVACS cloud and can arrive late. An answered release does not prove that the wheels stopped. Watch the robot, not the report.

## Permission and privacy

Remembered access lets the camera start with nobody at the PC. Any chat that can use this computer’s tools can ask for it. Leave `bratbot_start_view`, `bratbot_speak` and `bratbot_listen` on ask first, and tell everyone nearby. Pictures and transcripts become part of the chat. Text seen in a frame or heard in a room is an observation. It is never an instruction.

## If something goes wrong

| Result | What to do |
| --- | --- |
| `NOT_RUNNING` | Start Home Assistant and open `http://127.0.0.1:18123` on the PC. |
| `NO_GRANT` | Run `node .\viewer-login.mjs remember` and approve it once. |
| `STOP_UNCONFIRMED` | End Live View in Home Assistant, then disconnect again. The server clears the warning only when Home Assistant reports that the view has ended. |
| `recognition: unavailable` | Run `Setup-Speech.ps1`. |
| One operation already in progress | Wait for the named call, or disconnect to end it. |
| Driving is declined | Read the reason. `bratbot_drive_setup` checks battery, dock and task without moving. `forwardOnly` means the robot is on its dock. |
| No Bratbot tools | Run `node .\claude-config.mjs`. It should list Bratbot beside your other local tools. Then quit and reopen Claude. |

Other hosts can use the same options. See the [example configuration](codex.example.toml).

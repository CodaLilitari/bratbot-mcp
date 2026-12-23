# Handoff · 22 December 2026

The Claude support on `main` was built on `ede193b` in two branches, `claude-host` and `claude-drive`. Neither branch is needed any more. The ChatGPT preview builds on that work.

## What we learned

| Finding | What to do with it |
| --- | --- |
| The robot accepts `forward` while it is docked. The ECOVACS app sends it without a charging check. | A drive can start on the dock. |
| The robot can head home by itself after leaving the contacts. This happened during both the [Claude](FIELD-NOTES.md#a-first-visit-from-the-web) and [ChatGPT](FIELD-NOTES.md#a-visit-from-chatgpt) trials. | Watch after an idle report. A permitted tap request that encounters a return can cancel it without making the requested move. Get a new picture and human clearance before deciding what to do. |
| One stock `charge` request brings it home. It took 53 seconds from just outside the station. | `bratbot_send_home` |
| Near its station, a one-second forward press moved it 67 to 100 in its own units, which look like millimetres. | Do not plan with it. Nobody has measured open floor. |
| The voices read symbols out by name, and a busy PC can need more than 12 seconds to prepare a long line. | Both are handled in `native/synthesize.mjs`. |
| Tailscale reuses a connection to a local server for 90 seconds. Node closes an idle one after about five, and the next call can be lost. | This can happen to any Node server behind `tailscale serve` or `funnel`. Keep `keepAliveTimeout` above 90 seconds. |
| Ordinary chats in Claude’s Windows app [may not see local MCP servers](https://github.com/anthropics/claude-code/issues/116047). | Use a chat linked to the PC, or [the web connector](CLAUDE-WEB.md). |

## Other hosts

- **Codex:** [the example](codex.example.toml) has a `bratbot` entry that can ask to drive. It starts with these options in a test, but nobody has used it from Codex.
- **ChatGPT** uses [a separate launcher](CHATGPT.md) with its own address list, callback, pairing and conversation check. [A private plugin](FIELD-NOTES.md#a-visit-from-chatgpt) completed pairing, a postcard, live video, a voice exchange, one supervised forward tap and disconnect in one existing chat.
- One host at a time should drive. Each starts its own server, with its own window.

## Driving

| Part | What it does |
| --- | --- |
| `drive-window.ps1` | The window with **Allow** and **STOP**. It sends a sign of life several times a second and never contacts the robot. Its buttons stay off for the first 1.2 seconds, so a stray click or key cannot answer. |
| `drive-permission.mjs` | Ties each tap to that window. Counts moves, keeps the time, and ends on STOP, silence, a crash, a disconnect or an unanswered release. After a no or a STOP it waits 30 seconds before it asks again. |
| `permittedTap` in `native/drive-call.mjs` | One tap through the existing controller. The window, the picture and the host’s own signal must all hold at dispatch. |
| `stock.mjs`, `x1-portal.mjs` | One permit runs one tap. Only a permit allows 300 ms and more in all four directions, and any reported pose or location, because nothing is steered by it. The older modes keep their limits. |
| Leaving the dock | Only a permit allows it, and only forward. The charging contacts let go long before the robot is out of its station, so the server keeps turning and reverse off until the host passes `clearOfDock`, which it may do only after the person says so. The ECOVACS app sends forward from the dock without a charging check. |
| A return home | A robot that loses its contacts can start back by itself. The next permitted call sends one task stop, waits for idle and stops there, because the robot has turned. The host gets new pictures and decides again. It never does so below 25% battery. If the robot starts a task during a tap, the tap ends early. |
| `bratbot_send_home` | One stock `charge` request under the same window. It watches for up to 100 seconds, and only the charging contacts count as arrival. **STOP** or a broken window sends one task stop, also after the call has returned. Time running out or a disconnect lets the robot finish. |
| Longer presses | 600 and 1,000 ms, once a shorter tap has been answered under the same permission. |
| `claude-config.mjs install --drive` | Adds the option to the Claude entry. A plain `install` removes it. |

Checked offline: every way the permission can end, a STOP during a tap, one permit used twice, a stale picture, and the whole path over real stdio with a pretend Home Assistant, window and robot. In that run a STOP during a 300 ms tap sent the release after 91 ms and the backup at 600 ms.

The window script also ran in PowerShell 7 with stand-in form parts and the real `drive-permission.mjs`. It ignored a press in the first 1.2 seconds. Allow, No, Escape, a key while driving, STOP, a freeze and the end of the session each did what they should. Its text fits at 100% scale, measured with a font of the same width.

On a Windows 11 PC the driving tests pass and the real window opened in front with nothing connected. Its text and both buttons fit on a scaled 4K screen, the buttons came on after a moment, and it closed with its parent. A second pretend robot started in its station, turned back by itself once, and was driven out, turned and stopped.

**Not checked with the robot:** **STOP** in the window, and how far a press moves it on open floor.

## ChatGPT

The [owner guide](CHATGPT.md) covers pairing, the postcard and opening a timed visit. `chatgpt.mjs` reuses the Claude web transport and local driver. It pins Tailscale port 443 in both the check and the launcher. Claude can select a different port. Each host has its own pairing file and public client.

- Keep the PC controls separate from the tool list. The first successful postcard reserves the visit using the host’s conversation identifier. OAuth authenticates requests. Only the PC window opens the 15-minute visit. The driving window grants a separate permit.
- A successful `tools/list` shows that the server returned tools. Test that the intended model can actually call one and inspect its picture. The hosted trial succeeded after simplifying the input schemas, switching to JSON responses and refreshing the tools. The effect of each change in isolation is unknown.
- For offline regression checks, close the public launcher first. Run `node --test chatgpt.test.mjs remote.test.mjs`. The tests use stand-ins for the public proxy and robot. The HTTP tests need the loopback port free.

## Claude on the web

[The guide](CLAUDE-WEB.md) covers setup and who can get in. A chat on claude.ai has [used it once](FIELD-NOTES.md#a-first-visit-from-the-web) with the robot. The fixes that followed that visit are tested offline only.

| Part | What it does |
| --- | --- |
| `remote.mjs` | Serves the same tools over HTTP on `127.0.0.1:18787` and starts `tailscale funnel` in the foreground, so the public address ends with it. Shares one `--conversation` process, because the view and the driving permission live there. `--check` only reads. |
| `remote-pairing.mjs` | The OAuth side of the MCP library: an eight-digit code from the PC, rotating tokens, fingerprints on disk. Registering and opening the page store nothing. |
| `remote-window.ps1` | Address, code, last use, **Unpair**, **Turn off**. Never contacts the robot. |
| `native/fit.mjs`, `native/fit.py` | Make pictures smaller when an answer is over 140,000 characters. |

Checked offline: strangers, guessing, forged and old pages, token theft from another address, expiry, a restart, a lost Tailscale process and the first-use page. 30 deliberate breaks of these rules each made a test fail. The window script ran in PowerShell 7 with stand-in form parts. The real server ran behind it with a pretend Home Assistant, window and robot, one new connection per call. Dropping the connection 150 ms into a one-second press released it at 223 ms.

Tailscale’s own source shows that it refuses a port that is already in use, drops a foreground entry when its process ends, and replaces any forwarded address a visitor sends.

## What changed

| Before | Now | Where |
| --- | --- | --- |
| `bratbot_disconnect` was refused while another call ran. A start waiting for browser consent could hold the session for six minutes, and a late approval could still open the camera. | Disconnect cancels a pending start, read or drive, waits for its cleanup, then releases the viewer. A line or reply finishes first unless `now` is true. `bratbot_capabilities` also works during a call. | `operations.mjs`, `server.mjs` |
| One unconfirmed Stop blocked the viewer until the process restarted. | A later disconnect reads the status with remembered access. It clears the warning only if Home Assistant reports the view as ended. | `native/desktop-live.mjs`, `native/ha-viewer.mjs` |
| A host that passes on only `content` received an image or a sentence without the state. | Look, start, speak and listen also return their state as JSON text. | `camera.mjs`, `native/conversation.mjs` |
| A host with nobody at the PC could only wait for a browser or sign-in window. | `--saved-only` reports missing access at once. A start gives up after 200 seconds, because owners report that Claude Desktop [stops waiting after about four minutes](https://github.com/anthropics/claude-code/issues/65643). | `server.mjs`, `native/desktop-live.mjs` |
| Audio was offered to models that cannot take it. | `--transcript-only` removes every way to return sound. | `server.mjs` |
| A drive cut short reported only that the result was unconfirmed. | It keeps the record of its release attempts. | `native/drive-call.mjs` |
| Two local voices, one fixed default | A Red preset, and `--voice=NAME` sets the default for one host. The Claude entry uses Red. | `native/voice.py`, `native/synthesize.mjs`, `server.mjs` |
| The voice guide linked the v1.1 model release, whose model file fails the pinned digest, so setup refused it. | It links the v1.0 release, which matches both digests. | [Voices](VOICES.md) |
| A misread name had to be respelled in every line. | `say-as.mjs` keeps spellings on the PC and applies them to every voice. | `say-as.mjs`, `native/synthesize.mjs` |
| The recognizer expected one name, “Bratbot”. | It expects the three local voices by name too. It hears names more often and very occasionally invents one. | `native/transcribe.py`, [field notes](FIELD-NOTES.md#hearing-names) |
| No setup for Claude Desktop | `claude-config.mjs` adds, shows or removes the entry. It cannot write a motion mode. | [Guide](CLAUDE-DESKTOP.md) |

A listen reply still puts a requested WAV after the text and images. A transcribed reply is now one JSON block with the transcript and call state together.

## What was checked

- The first three problems were reproduced on `ede193b` through real stdio, using a loopback stand-in for Home Assistant. They no longer occur.
- 190 Node tests on Linux. None fail. 13 are skipped because they need Windows or the optional installs.
- On Windows 11 with Node 24, `setup.ps1` ran 143 tests before driving was added. 134 passed, 9 optional ones were skipped and none failed. The driving and web connector tests passed there later, before the last fixes. The full set has not run on Windows since.
- Breaking each new behavior in a copy made a test fail, 19 of 19.
- A supervised turn still finishes its releases after the client disconnects. This used a stand-in for the turn.
- The Python voice tests pass, including the generator against Live View 0.8.4. The voice extension itself is unchanged.
- The Red preset ran through `voice.py` on Linux with the pinned model. A local recognizer got all eight test lines right. It is as loud as Coda at the same gain.
- On that Windows PC, viewer access was approved once, saved and read back. `claude-config.mjs` then added the entry beside three local tools that Claude already shows. An earlier version of the command wrote to a folder that this Claude version no longer reads.
- One [live session](FIELD-NOTES.md#a-first-session-from-claude) with the robot from Claude Desktop: start, look, a cue with a six-second reply, three recent frames, disconnect. Everything returned as intended.
- **Not checked with the robot:** **STOP** in the driving window, disconnecting during a call, clearing an unconfirmed Stop, and the separate status entry.

## Next session on the PC

1. Say a line of nine to ten seconds through the robot while the PC is busy. It failed once before the limit was raised.
2. Press **STOP** during a longer press and during a trip home. Write down how late it lands each time.
3. Listen for one reply that uses a name, and see whether the transcript gets it.
4. Interrupt one start with a disconnect, then confirm in Home Assistant that the view has ended.
5. Restart Home Assistant once and check that the saved viewer access still opens the view.
6. On another PC, run `setup.ps1` and follow [Use Bratbot from Claude](CLAUDE-DESKTOP.md). An earlier prototype’s saved viewer access is separate.

## Open decisions

- **Voice extension on the running instance.** Both recorded sessions used estimated reply timing, which points to an older copy. It works. Rebuilding it with the [voice guide](native/VOICE.md) would give measured timing.
- **Staying off the dock.** Twice the robot went home by itself after one move. A watcher could cancel that while a person allows driving. Today only the next move does.
- **Proof of playback.** `bratbot_speak` cannot tell whether a line was heard. The robot’s microphone may pick up its own speaker. Nobody has tried.
- **Shorter replies.** A listen always runs for its full window. Ending early on silence needs a change in the extension.

## Related work elsewhere

- [Live View #8](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/pull/8) and [client #2114](https://github.com/DeebotUniverse/client.py/pull/2114) were both unmerged on 21 December. The latest SDK release is still 18.9.0.
- On-robot firmware is a separate track. Nothing here depends on it or changes the stock firmware.

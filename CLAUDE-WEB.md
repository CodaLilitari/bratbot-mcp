# Use Bratbot from Claude on the web

A chat on claude.ai or in the phone app cannot reach a program on your PC. This gives it a way in through [Tailscale Funnel](https://tailscale.com/kb/1223/funnel), for as long as a window on the PC stays open. The chat can then use the camera, the speaker and short microphone replies, and it can [ask to drive](CLAUDE-DESKTOP.md#let-claude-drive).

This has worked [once with the robot](FIELD-NOTES.md#a-first-visit-from-the-web), from an ordinary chat with an older Claude model. **Any chat with the paired connector enabled can request live tools while this window is open.** Keep confirmations on and disable the connector in other conversations. The [ChatGPT launcher](CHATGPT.md) has a separate one-chat postcard check and visit timer. Those controls do not apply here.

## Set it up once

1. Finish [the shared PC preparation](CLAUDE-DESKTOP.md#prepare-the-pc-once). Skip the Claude Desktop installation for this route. Driving also needs the [correct device name](README.md#try-a-live-connection) and remembered ECOVACS sign-in from `Read Bratbot.cmd`.
2. Install [Tailscale](https://tailscale.com/download) and sign in. The free plan is enough.
3. Run `node .\remote.mjs --check`. It only reads. It lists what already goes through Tailscale on this PC and the address Bratbot would use.
4. Double-click `Share Bratbot with Claude.cmd`. The first time, Tailscale may ask you to allow Funnel on its own page. A new public name can take several minutes to work.
5. In Claude on the web, [add a custom connector](https://claude.com/docs/connectors/custom/remote-mcp) with the full address from the window, including `/mcp`. Choose **Web** if asked for a connector type. Keep the sign-in settings it detects. Press **Connect** and type the eight digits from the window only on the matching pairing page. Keep codes and ECOVACS credentials out of chat.
6. Check **+** → **Connectors** in the chat you intend to use. Try the [Claude link check](README.md#first-visit) first. It reads the tool configuration without opening the camera.

## Returning visits

Start Home Assistant, run `node .\viewer-login.mjs check` and wait for an idle or stopped viewer. Open **Share Bratbot with Claude.cmd**. The pairing can be reused at the same address. If another service took the old port, compare the entire address in the window with the connector, including the port and `/mcp`.

Use the [first visit prompts](README.md#first-visit) for a picture and a spoken exchange. The web launcher already includes the option to ask for driving permission. The [same driving limits](CLAUDE-DESKTOP.md#let-claude-drive) apply. Finish with `bratbot_disconnect` and **Turn off** on the PC. Disconnecting the camera alone leaves the connector reachable.

## Who can get in

| Who | What they can do |
| --- | --- |
| Someone who knows the address | See a page that asks for a code. Every other request is refused unless it comes from [the addresses Claude uses](https://platform.claude.com/docs/en/api/ip-addresses). |
| Another Claude account | The same, until someone types the code from your window. A code works once, for ten minutes and five tries. |
| Your paired Claude account | Any chat with the connector turned on can use the camera, speaker and microphone without anyone at the PC. Driving still needs **Allow** in a window on the PC. |

Closing the window removes the public address, ends driving and releases the camera. Pairing again ends the earlier pairing. **Unpair** ends it at once. Only fingerprints of the keys are saved, in `%LOCALAPPDATA%\BratbotMCP\remote.json`.

The address contains your PC’s Tailscale name. It appears in public certificate logs, so strangers will find it and knock. The console window lists those who tried the connector itself.

Leave the camera, speaker and microphone tools on ask first. A chat set to approve tools by itself will not ask. Never type a code for a page you did not open yourself.

## What is different from Claude Desktop

- Claude accepts [about 150,000 characters](https://claude.com/docs/connectors/building) per answer. Pictures in a longer answer are made smaller with the optional [OpenCV setup](REVIEW.md#compare-images). Without it, some are left out. The stated width and height are those of the original.
- Losing the connection cancels the call. In a test with a pretend robot, a one-second press was released 223 ms after it began.
- The model gets short instructions with its tools: start the camera first, one call at a time, ask before driving.
- One Bratbot process answers every chat. Claude Desktop starts its own, so let only one of them drive.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Tailscale is off or signed out | Open it from the tray, connect, then start again. |
| Port already used | Something else on the PC shares it. Bratbot takes the next free one of 443, 8443 and 10000. It never changes another entry. |
| Claude cannot reach the server | Check that the window is open. Wait a few minutes after the first start. |
| `Turned away` with an address | This may be unrelated traffic. If Claude also failed, compare the source with [Claude’s published addresses](https://platform.claude.com/docs/en/api/ip-addresses) and check for an updated launcher. Keep the filter enabled. |
| The page is out of date | It lasts ten minutes and ends when the window closes. Press **Connect** in Claude again. |

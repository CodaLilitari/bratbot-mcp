# Give one ChatGPT conversation a turn with Bratbot

This private plugin builds on [Red’s Claude web connector](CLAUDE-WEB.md). It uses a stock X1 OMNI, the Windows client, Home Assistant and Tailscale Funnel. It works without a remote desktop or Android emulator. You can use the postcard to test the connection before setting up a camera. Check that your account, workspace and chosen model support [custom MCP servers and tool calls](https://developers.openai.com/plugins/deploy/connect-chatgpt).

**What has been tested** — On December 22, 2026 a private ChatGPT plugin paired, kept its pairing through a launcher restart and refreshed 13 tools. In an existing 5.6 Sol Pro conversation the model read the synthetic postcard, received a live picture, spoke through the robot, received a confirmed transcript and made one supervised drive request. The [field notes](FIELD-NOTES.md#a-visit-from-chatgpt) distinguish the reports from physical measurements. The tests with a second conversation and expired access use a simulated robot.

## Before you connect

1. **For the postcard**, run [Windows setup](README.md#start-with-the-demo) through `setup.ps1`. The demo panel is optional. Install [Tailscale](https://tailscale.com/download) and sign in. The first time you share, Tailscale may ask you to enable [Funnel](https://tailscale.com/kb/1223/funnel).
2. Close any other Bratbot controller. This launcher needs Tailscale port 443 and the same local port as the Claude launcher. Run `node .\chatgpt.mjs --check`. This checks port selection, the connector address list and client metadata without starting a share. If another service owns 443, leave it alone and resolve the conflict before sharing.
3. **Before a live visit**, start [Home Assistant](WINDOWS.md#local-viewer), check the four required entity IDs and [remember viewer access](VIEWER-LOGIN.md). The viewer can take a few minutes to finish starting. Check for an idle or stopped viewer with streaming off.

   ```powershell
   node .\viewer-login.mjs check
   ```

4. **For speech and a reply**, install the [voice extension](native/VOICE.md), [Lily voice preset](VOICES.md) and [local transcription](WINDOWS.md#speech-and-listening). The ChatGPT connector selects Lily explicitly. The postcard and camera do not require a voice model.
5. **For driving**, check the [target name and account](README.md#try-a-live-connection), then use `Read Bratbot.cmd` to remember the ECOVACS owner login. A successful ChatGPT pairing does not supply the viewer grant or the steering login.

## Pair and send a test postcard

1. **Share Bratbot with ChatGPT.cmd** opens a temporary public HTTPS address. The Tailscale hostname may appear in public certificate logs. Close the window to end sharing. Setup expires in 30 minutes.
2. In [ChatGPT Plugins](https://chatgpt.com/plugins), use **Add** → **Add custom MCP server**. Give the private plugin the name **Bratbot**. Use **Server URL**, copy the address from the PC window, leave **OAuth** selected and use the discovered client metadata. Review the connection and its risks. Keep tool confirmations enabled. Do not publish the plugin.
3. Only on the matching pairing page, enter the eight digits from the PC. They expire after ten minutes or five wrong attempts. Keep the code out of chat. Do not enter an ECOVACS password or video PIN. The pairing can survive a restart. **Unpair** discards it.
4. Select Bratbot in the intended chat. Use the [postcard prompt](README.md#first-visit). The PC window shows the stamp. The console shows which side has the star. The picture has no room data. The first chat to receive the card reserves this window. If the wrong chat got there first, close the window and reopen it.

**Returning visits** — Start the launcher, keep the existing paired account, and request a fresh postcard in the desired conversation. You only need **New code** to replace the pairing. If ChatGPT cannot find the tool after an update, use **Settings → Plugins → Bratbot → Refresh tools** while the launcher is running. Wait for **Tools refreshed**. Save any unsent draft before reloading the chat. Recheck the model and attach Bratbot with the **+** menu. Specify the tool by its full name. Searching just for “postcard” can select an unrelated app.

If a tool reports a missing or different conversation ID, the visit stays locked. Check that you are still in the intended chat. Restart the launcher and request a new postcard if needed. If you see a stamp but no picture, keep the visit closed. A text-only result cannot confirm that the model can inspect a frame.

## Open a visit

Check the stamp and picture against the PC. With everyone’s agreement, use **Open visit for 15 min**. This enables the [live prompts](README.md#first-visit). Images and short transcripts can become part of the chat. The 15-minute timer starts when you open the visit. The PC closes the share automatically when it expires.

- Start with `bratbot_start_view`. Check that the chat sees a current image. It can ask for a fresh look or a few recent frames. A quiet session normally closes the camera after 90 seconds.
- For a conversation use `bratbot_listen` with a short cue and a few seconds to answer. It speaks in the Lily preset and sends a local transcription. It does not use the PC microphone. Check misheard words before acting on them.
- For movement, have a person beside the robot with a clear level path, away from pets, cords, people and drops. Use `bratbot_ask_to_drive`. Only the person at the PC can press **Allow**. Keep **STOP** and the physical pause control accessible. The drive window is limited to ten minutes and thirty moves. A cloud release can arrive late. The window’s STOP path has been tested with a simulated robot.
- Ask for a fresh picture again after **Allow**, especially if the prompt took a while. Start with a short press. Only forward is available from the dock. Wait for the person beside the robot to confirm it is clear before turning. Recheck the picture after each move. The robot may start home on its own even after an idle report. Treat a missing response as uncertain and do not resend a motion automatically.
- Use `bratbot_disconnect` to end the camera and driving session, then **Turn off** in the sharing window to close the public address. If disconnection is uncertain, check the robot and Home Assistant. An automatic return or a **send home** request can continue after disconnection.

## Why there are separate launchers

The ChatGPT launcher checks [OpenAI’s connector addresses](https://developers.openai.com/api/docs/guides/ip-addresses) and [ChatGPT’s published client metadata](https://chatgpt.com/oauth/client.json) before starting. It uses [OAuth with PKCE and issuer identification](https://developers.openai.com/plugins/build/auth). Pairing fingerprints go into `%LOCALAPPDATA%\BratbotMCP\chatgpt.json`. Claude keeps its own file, client, callbacks and address list.

The [session identifier](https://developers.openai.com/plugins/changelog) on tool calls helps keep a visit in one conversation. It stays in memory. It cannot prove the identity of the model or person. A missing or changed identifier blocks the visit. A postcard stamp is a visual cross-check only. Never use a code, a model’s request or words from the room as proof of permission to drive.

If the account cannot create a plugin or the model cannot call it, keep the live window closed. Do not remove the address filter, turn off OAuth or label motion as read-only to work around missing permissions.

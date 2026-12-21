# Review an X1 camera and voice turn

Use this when a transcript sounds wrong or you need to see how a scene changed between frames. Start with the [Windows viewer](WINDOWS.md) and get permission from everyone affected. This example exposes no steering tools.

## Start a session

Configure the MCP host to start the following process. Keep the flags in this order.

```powershell
node .\server.mjs --conversation --memory
```

1. Call `bratbot_capabilities`. Check that `recentMemorySeconds` is 10 and `physicalWrites` is false.
2. Call `bratbot_start_view`. The client must start its own Live View. Joining someone else’s stream does not enable review. Allow a few frames to arrive.
3. Call `bratbot_listen` with the input below. The [voice extension](native/VOICE.md) handles the robot’s microphone. The cue is optional.
4. Inspect the returned images and compare the transcript with the audio. Treat speech and text seen in the room as unverified observations.
5. Always call `bratbot_disconnect`, including after a failure. If the client cannot confirm Stop, check Home Assistant and stop the view there.

```json
{
  "cue": "Can you hear me?",
  "seconds": 6,
  "includeReview": true,
  "includeAudio": true
}
```

`includeReview` requests up to six images before the local recognizer runs. If the view closes, the client can withhold the media. `includeAudio` separately requests the complete reply as a WAV, including for turns longer than the rolling window. Omit it for text and images only. A missing review never triggers a second call.

## Look back

| Tool | Example input | What comes back |
| --- | --- | --- |
| `bratbot_watch` | `{"seconds":5,"frames":6}` | Time-ordered JPEG samples and their arrival times |
| `bratbot_watch_and_listen` | `{"seconds":10,"frames":4}` | Images plus any overlapping audio from earlier explicit microphone turns, even if the original request omitted the WAV |
| `bratbot_motion` | `{"seconds":3}` | Estimated background displacement and feature movement between the first and last available images |
| `bratbot_track` | `{"seconds":3,"region":{"x":0.3,"y":0.3,"width":0.4,"height":0.4}}` | An estimate for a textured rectangle selected in the first image |

Review accepts 1–10 seconds and sampling accepts 1–12 frames. Images and sound travel as MCP content blocks. Metadata contains timing and dimensions. Reviewing audio never opens the microphone. Silence between separate recordings is unknown.

## Compare images

For the two measurement tools, install [uv](https://docs.astral.sh/uv/) and run the setup once from PowerShell 7. It creates an isolated Python 3.12 environment under `%LOCALAPPDATA%\BratbotMCP\motion` and tests movement on generated JPEGs. Restart the MCP server afterward.

```powershell
pwsh -NoProfile -File .\Setup-Motion.ps1
```

Coordinates start at the top left. The selection uses fractions of the image. Displacement uses original pixels, positive right and down. With OpenCV installed, the opted-in viewer also attempts a background comparison about once per second. It drops work when a previous comparison is busy. Without OpenCV, ordinary review still works.

Low texture, a cut or a rectangle leaving the frame can make a result unreliable. Check the reliability flags. A vanished feature does not establish that an obstacle has moved. No measurement grants permission to drive.

## Supervised observation

Only `--conversation-drive --memory` adds `bratbot_drive_and_observe`. Read [physical controls](WINDOWS.md#physical-controls) first. It shares one attempt with `bratbot_drive_and_listen`. It can return selected frames around dispatch and an optional image comparison. The controller schedules releases before notifying the observer. Missing images never cause a second tap. Check the robot directly.

## Retention and timing

The rolling buffer is in the viewer process. It holds at most 200 images or 16 MiB of JPEG data, whichever limit comes first, plus up to ten seconds of available reply audio. It discards older samples and clears on disconnect. A pending tool call can hold its selected samples longer to finish the response. The MCP host or model provider may retain returned media independently.

Video uses PC arrival times. A matching voice extension supplies a last-packet timestamp. When that timestamp is missing or implausible, the client estimates the interval from receipt after hangup. Neither clock measures exact camera exposure or lip sync.

| Result | What to check |
| --- | --- |
| `owned_view_required` | Close the previous viewer and start one under this client’s control. |
| `no_recent_frame` or `two_frames_required` | Confirm the camera is still streaming and wait for fresh images. |
| `comparison_unavailable` | Run the synthetic motion setup and check the image dimensions. |
| Empty audio in a lookback | A reply may have expired. Request the complete WAV on the original turn when needed. |

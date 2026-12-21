# Optional X1 voice extension

This adds one spoken line and an optional, time-limited reply to an **existing** ECOVACS Live View session. Only the builder and tests run offline. Live calls use the integration’s normal WebRTC and ECOVACS services. Obtain everyone’s consent before sending audio or requesting a reply.

## Build and roll back

1. Start from a trusted copy of [ECOVACS Live View 0.8.4](https://github.com/imcdo17-cyber/home-assistant-ecovacs-live/tree/d25e318102c13ed027c15e4842d0c0ebc795dcbc/custom_components/ecovacs_live). Use the component folder containing `manifest.json`, outside the active Home Assistant configuration. Use the upstream file layout without caches, links or extra files.
2. From this directory, use Python 3.11 or later. Replace `SOURCE` with that folder and `OUTPUT` with a **new** directory outside it, under an existing parent.

   ```sh
   python -I -B test_ha_speech.py SOURCE
   python -I -B ha_speech.py SOURCE OUTPUT
   python -I -B ha_speech.py SOURCE OUTPUT --verify
   ```

   The builder checks SHA-256 for `__init__.py` and `live_view.py` after normalizing line endings. It edits those two files in the copy, adds `bratbot_voice.py` and verifies every output byte. All other files pass through unchanged, including independently reviewed `client.py` and `config_flow.py` changes. Their contents are **not** authenticated by the builder. Discard incomplete output after any error.
3. Back up your existing component outside `custom_components`. With Home Assistant stopped, place the verified output folder at `custom_components/ecovacs_live`, then restart. To undo, stop Home Assistant, replace the entire folder with your backup and restart. An upstream update may replace these hooks.

## Reply timing

When a reply is available, this extension returns `reply_end_ms` with the time the last nonempty block was received, in Unix milliseconds on the Home Assistant host. The Windows [review tools](../REVIEW.md) fall back to receipt after hangup for older extensions or timestamps outside the call. Clock differences and buffering limit alignment with camera images.

## One turn

Use exactly one X1 nicknamed `Bratbot` (class `1b23du` or `1vxt52`). Verify that `button.bratbot_start_live_view` belongs to that robot. The caller must be an authenticated Home Assistant admin who pressed that button. Keep the existing session open with fresh video.

Send `POST /api/bratbot/speak` with `Content-Type: application/octet-stream`, an explicit length, `X-Bratbot-Format: s16le-24000-mono` and `X-Bratbot-Start` set to the exact current button state. Supply up to ten seconds of raw 24 kHz signed 16-bit little-endian mono PCM. Omit `X-Bratbot-Listen-Seconds` for speech only. Values 3 through 15 request a reply after successful sending, returned as base64 16 kHz mono PCM. Do not log the response.

The extension uses the viewer’s call controls and attempts to close its call. A `sent` result measures outbound traffic. It cannot establish audibility. Check `callClosed` separately and stop Live View when finished.

## Optional offline audio tests

Use a disposable Python 3.14 environment separate from Home Assistant. The following package setup requires network access unless already cached. The tests use a fake cloud, two stubbed Home Assistant imports, generated audio and loopback-only WebRTC.

```sh
python -m pip install "deebot-client==18.9.0" "aiortc==1.15.0" "av==17.1.0" "aiohttp==3.14.5" "pyOpenSSL==26.0.0" "cryptography==46.0.7"
python -I -B test_voice_call.py
python -I -B test_listen.py
python -I -B test_speech_loop.py
```

These versions reproduce one successful local test. With pyOpenSSL 26.5.1 and cryptography 51.0.1, the same loopback stalled before audio arrived. Leave Home Assistant’s dependency management intact. These checks do not verify live hardware or a running Home Assistant installation.

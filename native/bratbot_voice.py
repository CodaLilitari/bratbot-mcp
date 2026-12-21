"""One local line and an optional, bounded reply on Bratbot's WebRTC call.

No PC microphone, persistent recordings, session creation or movement.
Installed into a copy of the ECOVACS Live View component by ha_speech.py.
"""

import asyncio
import base64
import json
import time
from fractions import Fraction

from aiohttp import web
from aiortc import MediaStreamTrack
from aiortc.mediastreams import MediaStreamError
from av import AudioFrame, AudioResampler
from deebot_client.commands.json.common import JsonCommand
from deebot_client.message import HandlingResult, HandlingState
from homeassistant.components.http import KEY_HASS_USER, HomeAssistantView

RATE = 24_000
SAMPLES = RATE // 50
CHUNK = SAMPLES * 2
MAX_BYTES = RATE * 2 * 10
REPLY_RATE = 16_000


class Reply:
    """A fresh, single-turn buffer. Idle track frames never go through the resampler."""

    def __init__(self, seconds):
        self.end = time.monotonic() + seconds
        self.limit = seconds * REPLY_RATE * 2
        self.samples = bytearray()
        self.last_received_ms = None
        self.failed = False
        self.resampler = AudioResampler(format="s16", layout="mono", rate=REPLY_RATE)

    def accept(self, frame):
        if (
            self.failed
            or time.monotonic() >= self.end
            or len(self.samples) >= self.limit
        ):
            return
        try:
            for out in self.resampler.resample(frame):
                size = min(self.limit - len(self.samples), out.samples * 2)
                if size:
                    self.samples.extend(bytes(out.planes[0])[:size])
                    self.last_received_ms = round(time.time() * 1000)
        except Exception:  # noqa: BLE001 - discard failed media without logging its contents
            self.failed = True


class LocalSpeechTrack(MediaStreamTrack):
    """Paced 20 ms signed PCM frames. aiortc handles Opus encoding and timing."""

    kind = "audio"

    def __init__(self):
        super().__init__()
        self._pts = 0
        self._next_at = None
        self._clip = None
        self._pos = 0
        self._done = None
        self.call_busy = False
        self.reply = None

    def accept_remote(self, frame):
        if self.reply is not None:
            self.reply.accept(frame)

    async def listen(self, seconds, healthy):
        if type(seconds) is not int or not 3 <= seconds <= 15:
            raise ValueError("Expected 3 to 15 seconds")
        if self.reply is not None:
            return {"state": "busy"}
        window = self.reply = Reply(seconds)
        try:
            while True:
                if self.readyState != "live" or not healthy():
                    return {"state": "interrupted"}
                if window.failed:
                    return {"state": "decode_failed"}
                left = window.end - time.monotonic()
                if left <= 0 or len(window.samples) == window.limit:
                    break
                await asyncio.sleep(min(0.06, left))
            if len(window.samples) < REPLY_RATE:
                return {"state": "no_audio"}
            return {
                "state": "heard",
                "reply": base64.b64encode(window.samples).decode("ascii"),
                "reply_end_ms": window.last_received_ms,
            }
        finally:
            self.reply = None
            window.samples.clear()

    def cancel_line(self):
        self._clip = None
        if self._done and not self._done.done():
            self._done.set_result(False)

    def stop(self):
        self.cancel_line()
        super().stop()

    async def recv(self):
        loop = asyncio.get_running_loop()
        if self._next_at is not None:
            await asyncio.sleep(max(0, self._next_at - loop.time()))
        if self.readyState != "live":
            raise MediaStreamError
        now = loop.time()
        self._next_at = max(now - 0.008, self._next_at or now) + 0.02
        data = bytes(CHUNK)
        if self._clip is not None:
            data = self._clip[self._pos : self._pos + CHUNK].ljust(CHUNK, b"\0")
            self._pos += CHUNK
            if self._pos >= len(self._clip):
                self._clip = None
                if not self._done.done():
                    self._done.set_result(True)
        frame = AudioFrame(format="s16", layout="mono", samples=SAMPLES)
        frame.sample_rate = RATE
        frame.time_base = Fraction(1, RATE)
        frame.pts = self._pts
        frame.planes[0].update(data)
        self._pts += SAMPLES
        return frame

    async def play(self, pcm, healthy):
        if self._done is not None:
            return "busy"
        if not (2 <= len(pcm) <= MAX_BYTES and len(pcm) % 2 == 0):
            return "invalid_audio"
        if not healthy() or self.readyState != "live":
            return "not_live"
        self._done = asyncio.get_running_loop().create_future()
        # Brief bookends let the decoder open and drain without cutting syllables.
        self._clip = bytes(CHUNK * 8) + pcm + bytes(CHUNK * 10)
        self._pos = 0
        try:
            async with asyncio.timeout(len(pcm) / (RATE * 2) + 2.5):
                while not self._done.done():
                    if not healthy():
                        return "interrupted"
                    await asyncio.wait([self._done], timeout=0.08)
                return "completed" if self._done.result() else "interrupted"
        except TimeoutError:
            return "sender_timeout"
        finally:
            self.cancel_line()
            self._done = None
            self._pos = 0


def is_target(device):
    """Select only the configured nickname and supported X1 classes."""
    nickname = str(device.get("nick") or "").strip().casefold()
    return nickname == "bratbot" and device.get("class") in ("1b23du", "1vxt52")


def target(hass):
    matches = []
    for runtime in hass.data.get("ecovacs_live", {}).values():
        for device in runtime["devices"]:
            if is_target(device):
                matches.append(
                    (runtime, device, runtime["manager"].sessions.get(device["did"]))
                )
    return matches[0] if len(matches) == 1 else None


def find_live(hass):
    match = target(hass)
    return match[2] if match else None


class VoiceCall(JsonCommand):
    """The X1's call control, scoped to the active viewer. No command passthrough."""

    NAME = "getAudioCallState"

    def __init__(self, live, enabled=None):
        self.code = None
        self.state = None
        self.same_viewer = None
        self.viewer = live.session_info.client_id
        if not self.viewer:
            raise ValueError("No current viewer")
        if enabled is None:
            super().__init__()
        else:
            self.NAME = "setAudioCallState"
            super().__init__({"clientId": self.viewer, "state": int(enabled)})

    def __repr__(self):
        return self.NAME

    def _handle_response(self, event_bus, response):
        failed = HandlingResult(HandlingState.FAILED)
        if not isinstance(response, dict) or response.get("ret") != "ok":
            return failed
        value = response.get("resp", response)
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                return failed
        body = value.get("body") if isinstance(value, dict) else None
        if not isinstance(body, dict):
            return failed
        code = body.get("code")
        if type(code) is int:
            self.code = code
        if self.code != 0:
            return failed
        data = body.get("data")
        if isinstance(data, dict):
            if data.get("state") in (0, 1, "0", "1"):
                self.state = int(data["state"])
            if data.get("clientId"):
                self.same_viewer = data["clientId"] == self.viewer
        return HandlingResult.success()


async def control(runtime, robot, live, enabled=None):
    cmd = VoiceCall(live, enabled)
    try:
        async with asyncio.timeout(4):
            await cmd.execute(runtime["authenticator"], robot, None)
    except Exception:  # noqa: BLE001 - never expose cloud exceptions to callers
        return cmd
    return cmd


async def report_active(stream, ready, live, duration):
    # Progress events carry no device identifiers or controls.
    until = time.monotonic() + duration
    while ready() and time.monotonic() < until:
        if time.monotonic() - live._last_jpeg_monotonic > 0.9:
            break
        event = {
            "active": True,
            "at": round(time.time() * 1000),
            "remaining": round((until - time.monotonic()) * 1000),
        }
        await stream.write(json.dumps(event).encode() + b"\n")
        await asyncio.sleep(0.20)


async def make_call(match, pcm, connected, seconds=0, stream=None):
    runtime, robot, live = match
    link = audio_link(live)
    if not link or not isinstance(live.silent_audio, LocalSpeechTrack):
        return {"state": "not_live"}
    if link.currentDirection not in ("sendrecv", "sendonly"):
        return {"state": "no_send_audio"}
    if seconds and link.currentDirection != "sendrecv":
        return {"state": "no_receive_audio"}
    track = live.silent_audio
    if track.call_busy:
        return {"state": "busy"}
    track.call_busy = True

    def ready():
        return (
            connected()
            and not live.stop_event.is_set()
            and live.pc is not None
            and live.pc.connectionState == "connected"
            and live.status == "video_received"
            and time.monotonic() - live._last_jpeg_monotonic < 2.5
        )

    try:
        if not ready():
            return {"state": "not_live"}
        prior = await control(runtime, robot, live)
        if prior.state == 1:
            return {"state": "call_in_use"}
        if prior.state != 0:
            return {"state": "call_status_unknown", "callCode": prior.code}
        if not ready():
            return {"state": "not_live"}
        report = {"state": "call_start_failed"}
        release = True
        try:
            opened = await control(runtime, robot, live, True)
            report["callCode"] = opened.code
            if opened.code == 0 and ready():
                # Give the robot time to switch its speaker from prompts to call audio.
                await asyncio.sleep(0.65)
                current = await control(runtime, robot, live)
                if current.state == 1 and current.same_viewer is False:
                    release = False
                    return {"state": "call_in_use"}
                if current.state == 1 and ready():
                    progress = None
                    if stream is not None:
                        progress = asyncio.create_task(
                            report_active(
                                stream, ready, live, seconds + len(pcm) / (2 * RATE)
                            )
                        )
                    try:
                        report = await send_line(live, pcm, connected)
                        report["callActive"] = True
                        if seconds and report.get("state") == "sent":
                            report.update(await track.listen(seconds, ready))
                    finally:
                        if progress is not None:
                            progress.cancel()
                            await asyncio.gather(progress, return_exceptions=True)
                            if connected():
                                async with asyncio.timeout(1):
                                    await stream.write(b'{"active":false}\n')
                    await asyncio.sleep(0.25)
                else:
                    report = {"state": "call_not_active", "callCode": current.code}
        finally:
            # Even a timed-out Start may have reached the speaker. Close only our call.
            if release and runtime["manager"].sessions.get(robot["did"]) is live:
                closed = await asyncio.shield(control(runtime, robot, live, False))
                report["callClosed"] = closed.code == 0
            else:
                report["callClosed"] = False
        return report
    finally:
        track.call_busy = False


def audio_link(live):
    if not live or not live.pc or live.stop_event.is_set():
        return None
    return next(
        (
            t
            for t in live.pc.getTransceivers()
            if t.kind == "audio" and t.sender.track is live.silent_audio
        ),
        None,
    )


async def counters(sender):
    stats = await sender.getStats()
    return next(
        (
            (s.packetsSent, s.bytesSent)
            for s in stats.values()
            if s.type == "outbound-rtp" and s.kind == "audio"
        ),
        (0, 0),
    )


async def send_line(live, pcm, connected):
    link = audio_link(live)
    if not link or not isinstance(live.silent_audio, LocalSpeechTrack):
        return {"state": "not_live"}
    if link.currentDirection not in ("sendrecv", "sendonly"):
        return {"state": "no_send_audio"}
    track = live.silent_audio

    def healthy():
        return (
            connected()
            and not live.stop_event.is_set()
            and live.pc is not None
            and live.pc.connectionState == "connected"
            and live.status == "video_received"
            and time.monotonic() - live._last_jpeg_monotonic < 2.5
            and link.sender.track is track
            and track.readyState == "live"
            and link.currentDirection in ("sendrecv", "sendonly")
        )

    before = await counters(link.sender)
    state = await track.play(pcm, healthy)
    if state != "completed":
        return {"state": state}
    after = await counters(link.sender)
    packets, size = (a - b for a, b in zip(after, before))
    # Sender stats alone cannot establish what came out of a physical speaker.
    return {
        "state": "sent" if packets > 0 and size > 3 * packets else "unconfirmed",
        "packets": max(0, packets),
        "bytes": max(0, size),
        "duration_ms": round(len(pcm) * 500 / RATE),
    }


class SpeakView(HomeAssistantView):
    name = "api:bratbot:speak"
    url = "/api/bratbot/speak"
    requires_auth = True
    max_body_size = MAX_BYTES + 1

    def __init__(self, hass):
        self.hass = hass

    async def post(self, request):
        user = request.get(KEY_HASS_USER)
        if not user or not user.is_admin:
            raise web.HTTPForbidden()
        stamp = request.headers.get("X-Bratbot-Start")

        def same_start():
            start = self.hass.states.get("button.bratbot_start_live_view")
            return (
                start
                and stamp
                and stamp not in ("unknown", "unavailable")
                and start.state == stamp
                and start.context.user_id == user.id
            )

        if not same_start():
            return web.json_response({"state": "not_owned"})
        listen_for = request.headers.get("X-Bratbot-Listen-Seconds")
        if listen_for is not None and listen_for not in {str(i) for i in range(3, 16)}:
            raise web.HTTPBadRequest()
        if (
            request.content_type != "application/octet-stream"
            or request.headers.get("X-Bratbot-Format") != "s16le-24000-mono"
            or request.headers.get("Content-Encoding")
            or request.content_length is None
            or not 2 <= request.content_length <= MAX_BYTES
            or request.content_length % 2
        ):
            raise web.HTTPBadRequest()
        pcm = await request.read()
        if len(pcm) != request.content_length:
            raise web.HTTPBadRequest()
        match = target(self.hass)
        if not match or not match[2]:
            return web.json_response({"state": "not_live"})
        live = match[2]

        def connected():
            return (
                same_start()
                and request.transport is not None
                and not request.transport.is_closing()
                and find_live(self.hass) is live
            )

        stream = None
        if request.headers.get("X-Bratbot-Call-Progress") == "1" and listen_for:
            stream = web.StreamResponse(
                headers={
                    "Cache-Control": "no-store",
                    "Content-Type": "application/x-ndjson",
                }
            )
            await stream.prepare(request)
        try:
            result = await make_call(
                match, pcm, connected, int(listen_for or 0), stream
            )
        except Exception:  # noqa: BLE001 - no raw audio or upstream errors in responses
            result = {"state": "unconfirmed"}
        if stream is not None:
            await stream.write(json.dumps({"result": result}).encode() + b"\n")
            await stream.write_eof()
            return stream
        return web.json_response(result, headers={"Cache-Control": "no-store"})


def register_speech(hass):
    key = "bratbot_local_speech_registered"
    if not hass.data.get(key):
        hass.http.register_view(SpeakView(hass))
        hass.data[key] = True

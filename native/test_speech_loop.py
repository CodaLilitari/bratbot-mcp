"""Local Opus loopback. Use the default generated tone, or pipe mono s16le 24 kHz to --pcm."""

import asyncio
import json
import math
import sys
import time
from array import array
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_voice_call import v  # isort: skip
from aiortc import RTCConfiguration, RTCPeerConnection, RTCRtpSender

LocalSpeechTrack, MAX_BYTES, RATE, send_line = (
    v.LocalSpeechTrack,
    v.MAX_BYTES,
    v.RATE,
    v.send_line,
)


class SimulatedLive:
    """Supply a fresh simulated picture clock without opening video or Home Assistant."""

    status = "video_received"

    def __init__(self, pc):
        self.pc = pc
        self.stop_event = asyncio.Event()
        self.silent_audio = LocalSpeechTrack()

    @property
    def _last_jpeg_monotonic(self):
        return time.monotonic()


def tone():
    return array(
        "h", (round(6000 * math.sin(2 * math.pi * 440 * i / RATE)) for i in range(RATE))
    ).tobytes()


async def level(track):
    frame = await track.recv()
    assert (
        frame.sample_rate == 48000
        and frame.samples == 960
        and frame.format.name == "s16"
    )
    samples = memoryview(frame.planes[0]).cast("h")[
        : frame.samples * len(frame.layout.channels)
    ]
    return max(abs(min(samples)), abs(max(samples)))


async def silence(track, count=12):
    peak = max([await level(track) for _ in range(count)])
    assert peak <= 16, "decoded output did not settle to silence"
    return peak


async def loopback(pcm):
    tx = RTCPeerConnection(RTCConfiguration(iceServers=[]))
    rx = RTCPeerConnection(RTCConfiguration(iceServers=[]))
    live = SimulatedLive(tx)
    try:
        audio = tx.addTransceiver(live.silent_audio, direction="sendonly")
        opus = [
            c
            for c in RTCRtpSender.getCapabilities("audio").codecs
            if c.mimeType.lower() == "audio/opus"
        ]
        assert opus
        audio.setCodecPreferences(opus)
        # Restrict host ICE to loopback as well as disabling STUN/TURN.
        with patch("aioice.ice.get_host_addresses", return_value=["127.0.0.1"]):
            await tx.setLocalDescription(await tx.createOffer())
            await rx.setRemoteDescription(tx.localDescription)
            await rx.setLocalDescription(await rx.createAnswer())
            await tx.setRemoteDescription(rx.localDescription)
        track = rx.getReceivers()[0].track
        try:
            async with asyncio.timeout(8):
                before = await silence(track)
        except TimeoutError as exc:
            raise AssertionError(
                f"No loopback audio. Peer states {tx.connectionState}, {rx.connectionState}. "
                "See the test dependencies in VOICE.md."
            ) from exc

        async with asyncio.TaskGroup() as tasks:
            line = tasks.create_task(send_line(live, pcm, lambda: True))
            peak = active = 0
            while not line.done():
                value = await level(track)
                peak = max(peak, value)
                active += int(value > 200)
        result = line.result()
        assert result["state"] == "sent" and active >= 5
        assert result["duration_ms"] == round(500 * len(pcm) / RATE)
        # Drain the jitter buffer and any residual Opus tail before measuring quiet.
        for _ in range(15):
            await level(track)
        after = await silence(track)

        # Disconnect the caller during a known, sustained tone. Check the receiver
        # returns to silence well before the rest of that tone would have ended.
        connected = True
        async with asyncio.TaskGroup() as tasks:
            interrupted = tasks.create_task(
                send_line(live, tone() * 3, lambda: connected)
            )
            async with asyncio.timeout(1.5):
                while await level(track) <= 200:
                    pass
            connected = False
            async with asyncio.timeout(0.5):
                assert (await interrupted)["state"] == "interrupted"
        for _ in range(20):
            await level(track)
        cancelled = await silence(track)
        return {
            "codec": "opus",
            "decoded_hz": 48000,
            "duration_ms": result["duration_ms"],
            "packets": result["packets"],
            "bytes": result["bytes"],
            "decoded_peak": peak,
            "active_frames": active,
            "before_peak": before,
            "after_peak": after,
            "interrupted": True,
            "after_cancel_peak": cancelled,
        }
    finally:
        live.silent_audio.stop()
        await asyncio.gather(tx.close(), rx.close())


if __name__ == "__main__":
    if sys.argv[1:] == ["--pcm"]:
        data = sys.stdin.buffer.read(MAX_BYTES + 1)
    elif len(sys.argv) == 1:
        data = tone()
    else:
        raise SystemExit("Expected no arguments or --pcm")
    if not 2 <= len(data) <= MAX_BYTES or len(data) % 2:
        raise SystemExit("Invalid PCM byte count")
    print(json.dumps(asyncio.run(asyncio.wait_for(loopback(data), timeout=30))))

"""Local-only tests for one conversation turn. No devices or real accounts."""

import asyncio
import base64
import json
import math
import sys
import time
from array import array
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_voice_call import FakeCloud, v


def frame(rate, channels, index):
    n = rate // 50
    f = v.AudioFrame(
        format="s16", layout="mono" if channels == 1 else "stereo", samples=n
    )
    f.pts = index * n
    f.time_base = Fraction(1, rate)
    f.sample_rate = rate
    f.planes[0].update(
        array(
            "h",
            (
                round(5200 * math.sin(2 * math.pi * 500 * i / rate))
                for i in range(n)
                for c in range(channels)
            ),
        ).tobytes()
    )
    return f


async def main():
    track = v.LocalSpeechTrack()
    track.accept_remote(frame(8000, 1, 0))
    assert track.reply is None
    link = SimpleNamespace(
        kind="audio", sender=SimpleNamespace(track=track), currentDirection="sendrecv"
    )
    pc = SimpleNamespace(getTransceivers=lambda: [link], connectionState="connected")
    live = SimpleNamespace(
        pc=pc,
        silent_audio=track,
        stop_event=asyncio.Event(),
        status="video_received",
        _last_jpeg_monotonic=time.monotonic(),
        session_info=SimpleNamespace(client_id="current"),
    )
    cloud = FakeCloud("ok")
    robot = {"did": "fixture", "class": "1b23du", "resource": "fixture"}
    runtime = {
        "authenticator": cloud,
        "manager": SimpleNamespace(sessions={"fixture": live}),
    }
    match = (runtime, robot, live)
    progress = []

    async def write(data):
        assert cloud.open
        progress.append(json.loads(data))

    async def cue(*args):
        assert track.reply is None and cloud.open
        return {"state": "sent"}

    with patch.object(v, "send_line", side_effect=cue):
        task = asyncio.create_task(
            v.make_call(match, b"ok", lambda: True, 3, SimpleNamespace(write=write))
        )
        async with asyncio.timeout(3):
            while track.reply is None:
                await asyncio.sleep(0.01)
        for i in range(160):
            track.accept_remote(frame(8000, 1, i))
        result = await task
        assert progress[0]["active"] and 0 < progress[0]["remaining"] <= 3001
        assert progress[-1] == {"active": False}
        assert result["state"] == "heard" and result["callClosed"]
        assert cloud.events == ["query", 1, "query", 0]
        assert isinstance(result["reply_end_ms"], int) and result["reply_end_ms"] > 0
        raw = base64.b64decode(result["reply"], validate=True)
        assert len(raw) == 3 * 32000 and max(array("h", raw)) > 4800
        assert track.reply is None
    window = v.Reply(3)
    for i in range(10):
        window.accept(frame(48000, 2, i))
    assert not window.failed and 6000 < len(window.samples) <= 6400
    link.currentDirection = "sendonly"
    assert (await v.make_call(match, b"ok", lambda: True, 3))[
        "state"
    ] == "no_receive_audio"
    active = True
    waiting = asyncio.create_task(track.listen(3, lambda: active))
    await asyncio.sleep(0)
    assert (await track.listen(3, lambda: True))["state"] == "busy"
    track.accept_remote(frame(8000, 1, 0))
    active = False
    assert (await waiting) == {"state": "interrupted"} and track.reply is None
    waiting = asyncio.create_task(track.listen(3, lambda: True))
    await asyncio.sleep(0)
    waiting.cancel()
    try:
        await waiting
    except asyncio.CancelledError:
        pass
    assert track.reply is None
    track.stop()
    print(
        "PASS mono and stereo, cue before capture, bounded bytes, hangup, unavailable, busy, disconnect and cancellation"
    )


if __name__ == "__main__":
    asyncio.run(asyncio.wait_for(main(), timeout=15))

"""Use real SDK dispatch, a synthetic HTTP request and a fake cloud."""

import asyncio
import json
import logging
import sys
import time
from importlib.util import find_spec
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest import SkipTest
from unittest.mock import AsyncMock, patch

if not __debug__:
    raise RuntimeError("Run these tests without Python optimization")

if any(
    find_spec(name) is None for name in ("aiohttp", "aiortc", "av", "deebot_client")
):
    if __name__ == "__main__":
        raise SystemExit("Install the optional test dependencies in VOICE.md")
    raise SkipTest("Optional voice test dependencies are missing")

sys.path.insert(0, str(Path(__file__).resolve().parent))
# Replace only the two Home Assistant imports, without starting an HA instance.
http = ModuleType("homeassistant.components.http")
http.HomeAssistantView = object
http.KEY_HASS_USER = "test-user"
previous = sys.modules.get(http.__name__)
sys.modules[http.__name__] = http
try:
    import bratbot_voice as v
finally:
    if previous is None:
        del sys.modules[http.__name__]
    else:
        sys.modules[http.__name__] = previous


async def check_access():
    views = []
    start = SimpleNamespace(state="start", context=SimpleNamespace(user_id="owner"))
    hass = SimpleNamespace(
        data={},
        states={"button.bratbot_start_live_view": start},
        http=SimpleNamespace(register_view=views.append),
    )
    v.register_speech(hass)
    v.register_speech(hass)
    assert len(views) == 1
    view = views[0]
    assert view.requires_auth and not hasattr(view, "get")
    user = SimpleNamespace(is_admin=False, id="owner")
    headers = {"X-Bratbot-Start": "start", "X-Bratbot-Format": "s16le-24000-mono"}
    request = SimpleNamespace(
        get={v.KEY_HASS_USER: user}.get,
        headers=headers,
        content_type="application/octet-stream",
        content_length=2,
        read=AsyncMock(return_value=bytes(2)),
        transport=SimpleNamespace(is_closing=lambda: False),
    )

    async def reject(error):
        try:
            await view.post(request)
        except error:
            return
        raise AssertionError("Malformed or unauthorized request accepted")

    await reject(v.web.HTTPForbidden)
    user.is_admin = True
    user.id = "other"
    assert json.loads((await view.post(request)).body)["state"] == "not_owned"
    user.id = "owner"
    for stamp in (None, "unknown", "unavailable", "stale"):
        headers["X-Bratbot-Start"] = stamp
        assert json.loads((await view.post(request)).body)["state"] == "not_owned"
    headers["X-Bratbot-Start"] = "start"
    for length in ("0", "2", "16", "1.5", "04", ""):
        headers["X-Bratbot-Listen-Seconds"] = length
        await reject(v.web.HTTPBadRequest)
    del headers["X-Bratbot-Listen-Seconds"]
    for request.content_length in (v.MAX_BYTES + 2, None, 1, 3, 0):
        await reject(v.web.HTTPBadRequest)
    request.content_length = 2
    for key, value in (("X-Bratbot-Format", "invalid"), ("Content-Encoding", "gzip")):
        with patch.dict(headers, {key: value}):
            await reject(v.web.HTTPBadRequest)
    request.read.assert_not_awaited()
    request.content_length = 4
    await reject(v.web.HTTPBadRequest)
    request.content_length = 2
    assert json.loads((await view.post(request)).body)["state"] == "not_live"

    live = object()
    robot = {"nick": "Bratbot", "class": "1b23du", "did": "fixture"}
    runtime = {
        "devices": [robot],
        "manager": SimpleNamespace(sessions={"fixture": live}),
    }
    hass.data["ecovacs_live"] = {"one": runtime}
    assert v.find_live(hass) is live
    with patch.dict(robot, {"class": "1vxt52"}):
        assert v.find_live(hass) is live
    for change in ({"nick": "other"}, {"class": "unknown"}):
        with patch.dict(robot, change):
            assert v.find_live(hass) is None
    with patch.dict(hass.data["ecovacs_live"], {"two": runtime}):
        assert v.find_live(hass) is None

    async def inspect(match, pcm, connected, seconds, stream):
        assert connected() and match[2] is live and pcm == bytes(2)
        assert not seconds and stream is None
        with patch.dict(runtime["manager"].sessions, {"fixture": object()}):
            assert not connected()
        start.context.user_id = "other"
        assert not connected()
        return {"state": "interrupted"}

    with patch.object(v, "make_call", side_effect=inspect):
        response = await view.post(request)
        assert json.loads(response.body)["state"] == "interrupted"
        assert response.headers["Cache-Control"] == "no-store"


class FakeCloud:
    def __init__(self, mode):
        self.mode = mode
        self.events = []
        self.open = mode == "busy"

    async def authenticate(self):
        return SimpleNamespace(user_id="synthetic")

    async def post_authenticated(self, path, payload, **kwargs):
        setting = payload["cmdName"] == "setAudioCallState"
        if setting:
            data = payload["payload"]["body"]["data"]
            assert data["clientId"] == "current"
            self.open = bool(data["state"])
            self.events.append(int(self.open))
            if self.open and self.mode == "timeout":
                raise TimeoutError
            code = 4 if self.open and self.mode == "reject" else 0
            if self.mode == "stop_declined" and not self.open:
                code = 9
            return {"ret": "ok", "resp": {"body": {"code": code}}}
        assert payload["cmdName"] == "getAudioCallState"
        self.events.append("query")
        if self.mode == "unknown":
            return {"ret": "ok", "resp": {"body": {"code": 3}}}
        data = {
            "state": int(self.open),
            "clientId": "other" if self.mode == "other" else "current",
        }
        return {"ret": "ok", "resp": {"body": {"code": 0, "data": data}}}


async def check(mode, expected, events):
    track = v.LocalSpeechTrack()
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
    robot = {"did": "fixture", "class": "1b23du", "resource": "fixture"}
    cloud = FakeCloud(mode)
    runtime = {
        "authenticator": cloud,
        "manager": SimpleNamespace(sessions={"fixture": live}),
    }

    async def play(*args):
        cloud.events.append("play")
        assert cloud.open
        if mode == "cancel":
            raise asyncio.CancelledError
        return {"state": "sent"}

    with patch.object(v, "send_line", side_effect=play):
        try:
            result = await v.make_call((runtime, robot, live), bytes(4), lambda: True)
            assert expected == result["state"], (mode, result)
            assert "current" not in str(result)
            if 0 in events:
                assert result["callClosed"] == (mode != "stop_declined")
        except asyncio.CancelledError:
            assert mode == "cancel"
    assert cloud.events == events, (mode, cloud.events)
    assert not track.call_busy
    track.stop()


async def main():
    await check_access()
    print(
        "PASS registration, admin, owner, start stamp, input bounds, target and session change"
    )
    speak = ["query", 1, "query", "play", 0]
    for case in (
        check("ok", "sent", speak),
        check("cancel", None, speak),
        check("busy", "call_in_use", ["query"]),
        check("unknown", "call_status_unknown", ["query"]),
        check("other", "call_in_use", ["query", 1, "query"]),
        check("reject", "call_start_failed", ["query", 1, 0]),
        check("timeout", "call_start_failed", ["query", 1, 0]),
        check("stop_declined", "sent", speak),
    ):
        await case
    print(
        "PASS call order, cancellation, busy, unknown, replaced, rejected, timeout and failed stop"
    )


if __name__ == "__main__":
    logging.disable(
        logging.CRITICAL
    )  # One fixture deliberately simulates a transport timeout.
    asyncio.run(asyncio.wait_for(main(), timeout=25))

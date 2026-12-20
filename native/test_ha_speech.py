"""Exercise the generator with a tiny dummy component or a local upstream copy."""

import hashlib
import stat
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ha_speech as builder


def fixture():
    files = dict.fromkeys(builder.FILES, b"")
    files["manifest.json"] = b'{"domain":"ecovacs_live","version":"0.8.4"}'
    files["__init__.py"] = (
        b"from .live_view import LiveViewManager\n"
        b"def setup(hass):\n    hass.data.setdefault(DOMAIN, {})\n"
    )
    files["live_view.py"] = (
        b"from .pin import encode_live_view_pin\n"
        b"class Stub:\n"
        b"    def __init__(self, robot):\n"
        b"        self.silent_audio = SilentAudioTrack()\n"
        b"        self._install_opus_rewriter()\n"
        b"    async def receive(self, track):\n"
        b"            while True:\n"
        b"                await track.recv()\n"
        b"                self.audio_frames += 1\n"
    )
    return files


class GeneratorTests(unittest.TestCase):
    upstream = None

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / "source"
        self.output = Path(temp.name) / "output"
        (self.source / "translations").mkdir(parents=True)
        if self.upstream is None:
            files = fixture()
            # Only the dummy sources use synthetic pins. With a real source
            # argument, exercise exactly the production hashes and layout.
            pins = {key: hashlib.sha256(files[key]).hexdigest() for key in builder.PINS}
            self.enterContext(patch.dict(builder.PINS, pins))
        else:
            files = builder.read_component(self.upstream)
        for name, data in files.items():
            (self.source / name).write_bytes(data)

    def test_fresh_output_and_recheck(self):
        for name in ("client.py", "config_flow.py"):
            with (self.source / name).open("ab") as file:
                file.write(b"\n# independent user change\n")
        original = builder.read_component(self.source)
        builder.generate(self.source, self.output)
        self.assertEqual(original, builder.read_component(self.source))
        result = builder.read_component(self.output, extended=True)
        self.assertEqual(
            {name for name in original if original[name] != result[name]},
            set(builder.PINS),
        )
        self.assertIn(b"register_speech(hass)", result["__init__.py"])
        self.assertIn(
            b"if is_target(robot) else SilentAudioTrack()", result["live_view.py"]
        )
        self.assertIn(b"self.silent_audio.accept_remote(frame)", result["live_view.py"])
        self.assertEqual(
            result[builder.HELPER],
            Path(builder.__file__).with_name(builder.HELPER).read_bytes(),
        )
        builder.generate(self.source, self.output, verify_only=True)
        (self.output / "client.py").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            builder.generate(self.source, self.output, verify_only=True)
        self.assertEqual((self.output / "client.py").read_bytes(), b"changed")

    def test_windows_checkout(self):
        for name in builder.PINS:
            path = self.source / name
            path.write_bytes(
                path.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            )
        builder.generate(self.source, self.output)
        for name in builder.PINS:
            text = (self.output / name).read_bytes()
            self.assertNotIn(b"\n", text.replace(b"\r\n", b""))

    def test_unexpected_input(self):
        for name in (*builder.PINS, "manifest.json"):
            with self.subTest(name=name):
                path = self.source / name
                saved = path.read_bytes()
                path.write_bytes(b"{}")
                with self.assertRaises(ValueError):
                    builder.generate(self.source, self.output)
                self.assertFalse(self.output.exists())
                path.write_bytes(saved)
        (self.source / builder.HELPER).write_bytes(b"unexpected")
        with self.assertRaises(ValueError):
            builder.generate(self.source, self.output)
        self.assertFalse(self.output.exists())

    def test_no_overwrite_or_in_place(self):
        self.output.mkdir()
        with self.assertRaises(FileExistsError):
            builder.generate(self.source, self.output)
        self.assertEqual(list(self.output.iterdir()), [])
        for target in (self.source, self.source / "new"):
            with self.assertRaises(ValueError):
                builder.generate(self.source, target)

    def test_link_rejected(self):
        path = self.source / "strings.json"
        path.unlink()
        try:
            path.symlink_to(self.source / "translations" / "en.json")
        except OSError:
            # Unprivileged Windows test runs may not create symlinks. In that
            # case simulate a reparse point at the file metadata boundary.
            path.write_bytes(b"")
            real_lstat = Path.lstat

            def lstat(item):
                if item == path:
                    return SimpleNamespace(
                        st_mode=stat.S_IFREG,
                        st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT,
                    )
                return real_lstat(item)

            self.enterContext(patch.object(Path, "lstat", lstat))
        with self.assertRaises(ValueError):
            builder.generate(self.source, self.output)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    if len(sys.argv) == 2 and not sys.argv[1].startswith("-"):
        GeneratorTests.upstream = Path(sys.argv.pop())
    unittest.main(verbosity=2)

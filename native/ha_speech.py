"""Build or check a separate ECOVACS Live View component with Bratbot voice.

Only standard-library code runs here. Nothing is downloaded, imported from
the component, installed in Home Assistant, or changed in the source tree.
"""

import argparse
import hashlib
import json
import stat
from pathlib import Path

# imcdo17-cyber/home-assistant-ecovacs-live, d25e318102c13ed027c15e4842d0c0ebc795dcbc
# Pin exactly the files we edit, after normalizing checkout line endings.
PINS = {
    "__init__.py": "f463507db7ae69774b7164b01dde7bf7d5637bbfb3d7192f3ddf24a515ce8d49",
    "live_view.py": "41c3825991bbc5b5b647e302ea286f140a7a386c1e4f446c32a67574f66ae204",
}
HELPER = "bratbot_voice.py"
FILES = {
    *PINS,
    "README.md",
    "button.py",
    "camera.py",
    "client.py",
    "config_flow.py",
    "const.py",
    "entity.py",
    "manifest.json",
    "pin.py",
    "sensor.py",
    "strings.json",
    "translations/en.json",
}


def require_path(path, kind):
    info = path.lstat()
    if not kind(info.st_mode) or (
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ):
        raise ValueError(f"Unexpected file type or link at {path.name}")


def read_component(folder, *, extended=False):
    """Require the clean component layout. Never copy caches or other extras."""
    require_path(folder, stat.S_ISDIR)
    expected = FILES | {HELPER} if extended else FILES
    at_root = {name.split("/")[0] for name in expected}
    if {item.name for item in folder.iterdir()} != at_root:
        raise ValueError("Expected the exact ecovacs_live 0.8.4 file set")
    locale = folder / "translations"
    require_path(locale, stat.S_ISDIR)
    if {item.name for item in locale.iterdir()} != {"en.json"}:
        raise ValueError("Unexpected translation file set")
    files = {}
    for name in sorted(expected):
        path = folder / name
        require_path(path, stat.S_ISREG)
        files[name] = path.read_bytes()
    return files


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Could not identify a unique voice insertion point")
    return text.replace(old, new, 1)


def patch_live(text):
    line = "from .pin import encode_live_view_pin"
    text = once(
        text, line, "from .bratbot_voice import LocalSpeechTrack, is_target\n" + line
    )
    # Keep the stock silence path for every unrelated robot.
    text = once(
        text,
        "self.silent_audio = SilentAudioTrack()",
        "self.silent_audio = LocalSpeechTrack() if is_target(robot) else SilentAudioTrack()",
    )
    text = once(
        text,
        "        self._install_opus_rewriter()\n",
        "        if not isinstance(self.silent_audio, LocalSpeechTrack):\n"
        "            self._install_opus_rewriter()\n",
    )
    return once(
        text,
        "                await track.recv()\n                self.audio_frames += 1",
        "                frame = await track.recv()\n"
        "                if isinstance(self.silent_audio, LocalSpeechTrack):\n"
        "                    self.silent_audio.accept_remote(frame)\n"
        "                self.audio_frames += 1",
    )


def patch_init(text):
    line = "from .live_view import LiveViewManager"
    text = once(text, line, "from .bratbot_voice import register_speech\n" + line)
    line = "    hass.data.setdefault(DOMAIN, {})"
    return once(text, line, line + "\n    register_speech(hass)")


def build(source):
    files = read_component(source)
    manifest = json.loads(files["manifest.json"])
    if not isinstance(manifest, dict) or (
        manifest.get("domain"),
        manifest.get("version"),
    ) != ("ecovacs_live", "0.8.4"):
        raise ValueError("Expected ecovacs_live version 0.8.4")
    for name, patch in (("__init__.py", patch_init), ("live_view.py", patch_live)):
        raw = files[name]
        lf = raw.replace(b"\r\n", b"\n")
        if hashlib.sha256(lf).hexdigest() != PINS[name]:
            raise ValueError(f"Unexpected source hash for {name}")
        edited = patch(lf.decode("utf-8")).encode("utf-8")
        files[name] = edited.replace(b"\n", b"\r\n") if b"\r\n" in raw else edited
    helper = Path(__file__).with_name(HELPER)
    require_path(helper, stat.S_ISREG)
    files[HELPER] = helper.read_bytes()
    for name in (*PINS, HELPER):
        compile(files[name], name, "exec")
    return files


def generate(source, output, *, verify_only=False):
    if output.resolve().is_relative_to(source.resolve(strict=True)):
        raise ValueError("Use an independent output directory outside the source")
    files = build(source)
    if not verify_only:
        # Refuse even an empty destination. Write the manifest last, after the
        # other files, so an interrupted copy cannot be mistaken for an install.
        output.mkdir()
        (output / "translations").mkdir()
        for name in sorted(files, key=lambda n: n == "manifest.json"):
            with (output / name).open("xb") as out:
                out.write(files[name])
    if read_component(output, extended=True) != files:
        raise ValueError("Output differs from the expected component")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "source", type=Path, help="trusted, clean 0.8.4 component directory"
    )
    parser.add_argument("output", type=Path, help="new directory in an existing parent")
    parser.add_argument(
        "--verify", action="store_true", help="check an existing build without writing"
    )
    args = parser.parse_args()
    try:
        generate(args.source, args.output, verify_only=args.verify)
    except (OSError, ValueError, SyntaxError) as exc:
        parser.error(str(exc))
    print(f"Verified ECOVACS Live View 0.8.4 with Bratbot voice at {args.output}")


if __name__ == "__main__":
    main()

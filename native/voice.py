"""Render a single English line as raw 24 kHz mono s16le on stdout."""
from pathlib import Path
import sys


# Stock Kokoro style weights, speaking rate and pitch ratio.
PROFILES = {
    "coda": ({"af_kore": .45, "af_bella": .25, "af_nicole": .20, "af_aoede": .10}, .95, .958),
    "lily": ({"af_heart": .64, "af_bella": .24, "af_nova": .12}, .94, 1.0),
    "red": ({"bf_emma": .55, "af_nicole": .25, "af_sarah": .20}, 1.05, .94),
}


def main():
    folder = Path(sys.argv[1])
    weights, speed, pitch = PROFILES[sys.argv[2]]
    line = sys.stdin.buffer.read(1025).decode("utf8")
    if not 1 <= len(line) <= 240 or not line.isprintable() or "<" in line or ">" in line:
        raise ValueError

    import numpy as np
    import onnxruntime as rt
    from kokoro_onnx import Kokoro

    opt = rt.SessionOptions()
    opt.intra_op_num_threads = 4
    opt.inter_op_num_threads = 1
    opt.add_session_config_entry("session.intra_op.allow_spinning", "0")
    session = rt.InferenceSession(str(folder / "kokoro-v1.0.onnx"), sess_options=opt,
                                  providers=["CPUExecutionProvider"])
    engine = Kokoro.from_session(session, str(folder / "voices-v1.0.bin"))
    style = sum(engine.get_voice_style(key) * weight for key, weight in weights.items())
    phones = engine.tokenizer.phonemize(line, "en-us")
    if len(phones) > 300:
        sys.exit(2)
    samples, rate = engine.create(phones, style, speed=speed, is_phonemes=True, sentence_pause=.17)
    if rate != 24000 or not len(samples) or not np.isfinite(samples).all():
        raise ValueError
    if pitch != 1:
        samples = np.interp(np.arange(0, len(samples), pitch), np.arange(len(samples)), samples)
    if len(samples) > rate * 10:
        sys.exit(2)
    peak = np.max(np.abs(samples))
    if peak < .001:
        raise ValueError
    # Gently compress the peaks before the shared per-line gain stage.
    samples = np.tanh(1.35 * samples / peak)
    pcm = np.rint(samples * (23000 / np.tanh(1.35))).astype("<i2")
    sys.stdout.buffer.write(pcm.tobytes())


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)

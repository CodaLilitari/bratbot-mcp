"""Offline English recognition of a single bounded 16 kHz PCM clip on stdin."""
from pathlib import Path
import sys


def main():
    packages, model = map(Path, sys.argv[1:])
    limit = 16000 * 2 * 15
    raw = sys.stdin.buffer.read(limit + 1)
    if not 2 <= len(raw) <= limit or len(raw) % 2:
        raise ValueError
    if not all((model / name).is_file() for name in
               ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt")):
        raise FileNotFoundError

    sys.path.insert(0, str(packages))
    import numpy as np
    from faster_whisper import WhisperModel

    audio = np.frombuffer(raw, dtype="<i2").astype(np.float32)
    audio -= audio.mean()
    peak = np.max(np.abs(audio))
    if peak < 8:
        return
    # Recover quiet speech without feeding full-scale noise into the detector.
    audio *= 0.8 / max(peak, 2048)
    recognizer = WhisperModel(str(model), device="cpu", compute_type="int8",
                              cpu_threads=4, local_files_only=True)
    # Expect the robot and the voices by name. FIELD-NOTES.md has the gain and the cost.
    segments, _ = recognizer.transcribe(
        audio, language="en", beam_size=2, temperature=0.0, max_new_tokens=128,
        hotwords="Talking with Red, Coda, Lily and Bratbot.",
        condition_on_previous_text=False,
        without_timestamps=True, vad_filter=True,
        vad_parameters=dict(threshold=0.35, min_speech_duration_ms=100,
                            min_silence_duration_ms=500, speech_pad_ms=250),
    )
    text = " ".join(segment.text.strip() for segment in segments)
    sys.stdout.buffer.write(" ".join(text.split()).encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)

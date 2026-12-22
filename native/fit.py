"""Shrink JPEGs until each fits a byte budget. No camera or drive access."""
import base64
import json
import sys

import cv2
import numpy as np


def fit(data, budget):
    raw = base64.b64decode(data, validate=True)
    if not (100 <= len(raw) <= 2_400_000 and raw.startswith(b"\xff\xd8\xff")):
        raise ValueError()
    if len(raw) <= budget:
        return data
    img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    height, width = img.shape[:2]
    if width > 4096 or height > 2160:
        raise ValueError()
    for wanted in (width, 960, 800, 640, 480, 400, 320):
        if wanted > width:
            continue
        small = img if wanted == width else cv2.resize(
            img, (wanted, round(height * wanted / width)), interpolation=cv2.INTER_AREA)
        for quality in (82, 70, 58):
            done, out = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, quality])
            if done and len(out) <= budget:
                return base64.b64encode(out.tobytes()).decode()
    raise ValueError()


if __name__ == "__main__":
    asked = json.load(sys.stdin)
    json.dump([fit(data, asked["budget"]) for data in asked["pictures"]], sys.stdout)

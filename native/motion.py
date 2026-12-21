"""Estimate image-plane translation between two JPEGs. No camera or drive access."""
import base64
import json
import sys

import cv2
import numpy as np


def decode(data, width, height, size):
    raw = base64.b64decode(data, validate=True)
    if not (100 <= len(raw) <= 2_400_000 and raw.startswith(b"\xff\xd8\xff")
            and raw.endswith(b"\xff\xd9")):
        raise ValueError()
    # The parent also limits the codec's allocation before decoding the JPEG.
    img = cv2.imdecode(np.frombuffer(raw, np.uint8),
                       cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
    if img is None or img.shape != (height, width):
        raise ValueError()
    return cv2.resize(img, size, interpolation=cv2.INTER_AREA) if size != (width, height) else img


def follow(first, last, mask, selected):
    """Find distinct corners and discard poor and non-reversible correspondences."""
    points = cv2.goodFeaturesToTrack(first, 100 if selected else 500, 0.015,
                                     4 if selected else 8, mask=mask)
    empty = np.empty((0, 2), np.float32)
    if points is None:
        return 0, empty, empty
    opts = dict(winSize=(17, 17), maxLevel=3)
    moved, ok, error = cv2.calcOpticalFlowPyrLK(first, last, points, None, **opts)
    back, reverse_ok, _ = cv2.calcOpticalFlowPyrLK(last, first, moved, None, **opts)
    good = (ok & reverse_ok).ravel().astype(bool)
    good &= (error.ravel() <= 18) & (np.linalg.norm((back - points)[:, 0], axis=1) <= 1.25)
    good &= ((moved[:, 0] >= 0) & (moved[:, 0] < first.shape[::-1])).all(axis=1)
    return len(points), points[good, 0], (moved - points)[good, 0]


def summarize(count, points, shifts, extent, scale, selected=False):
    # Fit a translation only. Reject a tiny moving cluster as evidence for
    # whole-scene motion, and return unknown instead of an invented zero.
    need = 5 if selected else 15
    median = np.median(shifts, axis=0) if len(shifts) else np.zeros(2)
    agree = np.linalg.norm(shifts - median, axis=1) <= 2.5
    n = int(agree.sum())
    fraction = n / len(shifts) if len(shifts) else 0
    reason = None
    if count < need:
        reason = "insufficient_features"
    elif len(shifts) < need or len(shifts) < count * 0.25:
        reason = "too_few_matches"
    elif n < need or fraction < 0.6:
        reason = "inconsistent_motion"
    elif np.any(np.ptp(points[agree], axis=0) < extent * (0.15 if selected else 0.3)):
        reason = "insufficient_coverage"
    dx = dy = None
    if reason is None:
        dx, dy = np.round(np.median(shifts[agree], axis=0) / scale, 2).tolist()
    return dict(reliable=reason is None, reason=reason, features=count, matches=len(shifts),
                inliers=n, inlierFraction=round(fraction, 4), dxPx=dx, dyPx=dy)


def update(track, region, full_size, background):
    track.update(region=None, relativeDxPx=None, relativeDyPx=None)
    if not track["reliable"]:
        return
    x = region["x"] + track["dxPx"] / full_size[0]
    y = region["y"] + track["dyPx"] / full_size[1]
    if x < 0 or y < 0 or x + region["width"] > 1 or y + region["height"] > 1:
        track.update(reliable=False, reason="out_of_view", dxPx=None, dyPx=None)
        return
    track["region"] = dict(region, x=x, y=y)
    if background["reliable"]:
        track["relativeDxPx"] = round(track["dxPx"] - background["dxPx"], 2)
        track["relativeDyPx"] = round(track["dyPx"] - background["dyPx"], 2)


def compare(payload):
    w, h, region = payload["width"], payload["height"], payload["region"]
    shrink = min(1, 960 / w, 720 / h)
    size = (round(w * shrink), round(h * shrink))
    scale = np.array(size) / (w, h)
    first, last = [decode(payload[key], w, h, size) for key in ("first", "last")]
    mask = np.full(first.shape, 255, np.uint8)
    track = None
    if region is not None:
        # Keep selected features separate from the background estimate.
        origin = np.array([region["x"], region["y"]]) * size
        extent = np.array([region["width"], region["height"]]) * size
        x, y = np.floor(origin).astype(int)
        right, bottom = np.ceil(origin + extent).astype(int)
        mask[y:bottom, x:right] = 0
        selected = follow(first, last, 255 - mask, True)
        track = summarize(*selected, extent, scale, selected=True)

    scene = follow(first, last, mask, False)
    background = summarize(*scene, np.array(size), scale)
    shifts = scene[2]
    if track is not None:
        update(track, region, (w, h), background)
        shifts = np.concatenate((shifts, selected[2]))

    # Count feature residuals, not moving objects or percent of image area.
    threshold = round(3.5 / shrink, 2)
    local = dict(assessed=False, comparedFeatures=0, movingFeatures=None,
                 movingFraction=None, thresholdPx=threshold)
    if background["reliable"]:
        delta = shifts / scale - [background["dxPx"], background["dyPx"]]
        moving = int((np.linalg.norm(delta, axis=1) > threshold).sum())
        local.update(assessed=True, comparedFeatures=len(shifts), movingFeatures=moving,
                     movingFraction=round(moving / len(shifts), 4))
    return dict(units="Original image pixels, +x right, +y down. Region normalized from top left.",
                background=background, localMotion=local, track=track)


if __name__ == "__main__":
    try:
        cv2.setNumThreads(1)
        body = sys.stdin.buffer.read(6_401_025)
        if len(body) > 6_401_024:
            raise ValueError()
        print(json.dumps(compare(json.loads(body)), allow_nan=False))
    except Exception:
        sys.exit(1)

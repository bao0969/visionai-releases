"""Fake-camera test video for the packaged desktop app (y4m, 1280x960, 10 fps).

0-35 s  : GMDCSA-24 subject 4 alone (clip adl.20, zoomed 3x so the face is big enough to enrol).
35-65 s : 2x2 mosaic: s4 (another clip, adl.18, same clothes) + s1, s2, s3.
65-95 s : 3x2 mosaic: the same four + two more people (s1, s2 other clips).
"""
import subprocess
import sys

import cv2
import numpy as np

DATA, FFMPEG, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
W, H, FPS = 1280, 960, 10


class Clip:
    def __init__(self, name):
        self.cap = cv2.VideoCapture(f"{DATA}/behavior-dataset/{name}.mp4")
        self.fps = self.cap.get(cv2.CAP_PROP_FPS) or 30
        self.n = int(self.cap.get(cv2.CAP_PROP_FRAME_COUNT))

    def at(self, t):
        self.cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * self.fps) % max(1, self.n - 1))
        ok, frame = self.cap.read()
        return frame if ok else np.zeros((480, 640, 3), np.uint8)


def fit(img, w, h):
    """Letterbox into w x h, keeping the aspect ratio (clips are 640x480 or 1280x720)."""
    s = min(w / img.shape[1], h / img.shape[0])
    nw, nh = int(img.shape[1] * s), int(img.shape[0] * s)
    out = np.zeros((h, w, 3), np.uint8)
    y, x = (h - nh) // 2, (w - nw) // 2
    out[y:y + nh, x:x + nw] = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_AREA)
    return out


enrol = Clip("normal/gmdcsa24.s4.adl.20")
tiles4 = [Clip(n) for n in ("normal/gmdcsa24.s4.adl.18", "normal/gmdcsa24.s1.adl.05",
                            "normal/gmdcsa24.s2.adl.05", "normal/gmdcsa24.s3.adl.05")]
extra = [Clip(n) for n in ("normal/gmdcsa24.s1.adl.07", "normal/gmdcsa24.s2.adl.08")]

proc = subprocess.Popen([FFMPEG, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}",
                         "-r", str(FPS), "-i", "-", "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", OUT], stdin=subprocess.PIPE)
for i in range(95 * FPS):
    t = i / FPS
    if t < 35:
        f = enrol.at(t)
        frame = cv2.resize(f[40:400, 80:560], (W, H), interpolation=cv2.INTER_CUBIC)
    elif t < 65:
        frame = np.zeros((H, W, 3), np.uint8)
        for k, clip in enumerate(tiles4):
            r, c = divmod(k, 2)
            frame[r * 480:(r + 1) * 480, c * 640:(c + 1) * 640] = fit(clip.at(t), 640, 480)
    else:
        frame = np.zeros((H, W, 3), np.uint8)
        for k, clip in enumerate(tiles4 + extra):
            r, c = divmod(k, 3)
            frame[r * 480:(r + 1) * 480, c * 426:c * 426 + 426] = fit(clip.at(t), 426, 480)
    proc.stdin.write(frame.tobytes())
proc.stdin.close()
sys.exit(proc.wait())

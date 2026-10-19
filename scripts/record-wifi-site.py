#!/usr/bin/env python
"""Record the USB-attached Wi-Fi board's full-rate reports plus this PC's desk activity.

The board posts to the server at 10 s with only ~25 of 50 reports delivered; its serial
port carries every report. When the board sits at the operator's desk, this PC's input
idle time and lock state are weak, automatic labels: recent keyboard/mouse input means a
person within arm's reach of the board, a locked session or a long idle stretch means that
person has most likely left (other people may still be in the office).

Only idle seconds and the lock flag are sampled - never keys, windows or screen content.
`#` diagnostic lines (they include the board's IP) are not kept. Files stay outside the
repository. Opening the port with DTR/RTS low does not reset the board; while this runs
nothing else (for example USB pairing from the dashboard) can open the port.

    python scripts/record-wifi-site.py --port COM3 --out C:/Users/DP-IT/Downloads/du-an-data/wifi-csi/site-2026-10-19 --hours 24

Stops after --hours or when <out>/STOP exists. Writes hourly `serial-*.jsonl`
({"host": epoch ms, "line": raw protocol line}) and `desk-*.jsonl`
({"host": epoch ms, "idleMs": n, "locked": bool}, 1 Hz).
"""
from __future__ import annotations

import argparse
import ctypes
import json
import math
import sys
import threading
import time
from ctypes import wintypes
from pathlib import Path

import serial

KEEP = ('{"type":"csi_features"', '{"type":"status"', '{"type":"hello"')


class LastInput(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]


# Explicit signatures keep desktop handles intact on 64-bit Windows.
user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.GetLastInputInfo.argtypes = [ctypes.POINTER(LastInput)]
user32.GetLastInputInfo.restype = wintypes.BOOL
user32.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
user32.OpenInputDesktop.restype = wintypes.HANDLE
user32.CloseDesktop.argtypes = [wintypes.HANDLE]
user32.CloseDesktop.restype = wintypes.BOOL
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
kernel32.GetTickCount.argtypes = []
kernel32.GetTickCount.restype = wintypes.DWORD


def desk_state() -> tuple[int, bool]:
    info = LastInput()
    info.cbSize = ctypes.sizeof(info)
    if not user32.GetLastInputInfo(ctypes.byref(info)):
        raise ctypes.WinError(ctypes.get_last_error())
    idle = (kernel32.GetTickCount() - info.dwTime) & 0xFFFFFFFF
    # The input desktop cannot be opened while the session is locked.
    desktop = user32.OpenInputDesktop(0, False, 0x0100)
    if desktop:
        if not user32.CloseDesktop(desktop):
            raise ctypes.WinError(ctypes.get_last_error())
    return idle, not desktop


class Hourly:
    """Appends JSON lines to <prefix>-YYYYMMDD-HH.jsonl, one file per local hour."""

    def __init__(self, folder: Path, prefix: str):
        self.folder, self.prefix, self.key, self.file = folder, prefix, None, None
        self.lock = threading.Lock()

    def write(self, record: dict):
        key = time.strftime("%Y%m%d-%H")
        with self.lock:
            if key != self.key:
                if self.file:
                    self.file.close()
                self.file = (self.folder / f"{self.prefix}-{key}.jsonl").open("a", encoding="utf-8")
                self.key = key
            self.file.write(json.dumps(record, separators=(",", ":")) + "\n")
            self.file.flush()

    def close(self):
        with self.lock:
            if self.file:
                self.file.close()


def now_ms() -> int:
    return int(time.time() * 1000)


def sample_desk(out: Hourly, stop: threading.Event):
    while not stop.wait(1.0):
        idle, locked = desk_state()
        out.write({"host": now_ms(), "idleMs": idle, "locked": locked})


def read_serial(port: str, out: Hourly, stop: threading.Event, log):
    backoff = 1.0
    while not stop.is_set():
        try:
            link = serial.Serial()
            link.port, link.baudrate, link.timeout = port, 115200, 1.0
            link.dtr = link.rts = False  # keep the board running: no reset on open
            link.open()
            log(f"opened {port}")
            backoff = 1.0
            with link:
                while not stop.is_set():
                    raw = link.readline()
                    if not raw:
                        continue
                    line = raw.decode("utf-8", "replace").strip()
                    if line.startswith(KEEP):
                        try:
                            json.loads(line)
                        except ValueError:
                            continue
                        out.write({"host": now_ms(), "line": line})
        except serial.SerialException as error:
            log(f"serial error: {error}; retry in {backoff:.0f} s")
            stop.wait(backoff)
            backoff = min(backoff * 2, 60.0)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", default="COM3")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--hours", type=float, default=24.0)
    args = parser.parse_args(argv)
    if not math.isfinite(args.hours) or not 0 < args.hours <= 24:
        parser.error("--hours must be finite, positive and at most 24")
    args.out.mkdir(parents=True, exist_ok=True)
    status = (args.out / "recorder.log").open("a", encoding="utf-8")

    def log(message: str):
        status.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {message}\n")
        status.flush()

    stop = threading.Event()
    errors = []

    def worker(function, *parameters):
        try:
            function(*parameters)
        except Exception as error:
            errors.append(str(error))
            log(f"worker failed: {type(error).__name__}: {error}")
            stop.set()

    serial_out, desk_out = Hourly(args.out, "serial"), Hourly(args.out, "desk")
    threads = [threading.Thread(target=worker, args=(read_serial, args.port, serial_out, stop, log), daemon=True),
               threading.Thread(target=worker, args=(sample_desk, desk_out, stop), daemon=True)]
    log(f"start port={args.port} hours={args.hours}")
    for thread in threads:
        thread.start()
    deadline = time.monotonic() + args.hours * 3600
    try:
        while time.monotonic() < deadline and not (args.out / "STOP").exists() and not stop.is_set():
            stop.wait(min(1, max(0, deadline - time.monotonic())))
    finally:
        stop.set()
        for thread in threads:
            thread.join(timeout=5)
        serial_out.close()
        desk_out.close()
        log("stop")
        status.close()
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())

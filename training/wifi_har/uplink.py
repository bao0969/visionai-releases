"""Deterministic port of score-wifi-monitor.ts queue mechanics, not its network."""
from collections import deque
from dataclasses import dataclass

import numpy as np

from .data import normalize_window, read_reports

QUEUE_DEPTH = 40
MAX_LINES = 30


@dataclass
class Post:
    time_ms: float
    report_indices: list
    line_count: int


def simulate_queue(reports, interval_ms=10000):
    """Status before CSI, 1 Hz from first report, initial post +4 s then interval.

    40 shared lines, drop oldest, drain oldest 30 and RETAIN the remaining 10.
    Posts trigger on the next report at/after their deadline, just like the TS
    simulator. No latency, retries, status payload bytes or asynchronous HTTP
    duration; source timestamps are retained. No final queue flush is invented.
    """
    if interval_ms <= 0:
        raise ValueError("interval must be positive")
    if not reports:
        return [], {"dropped_lines": 0, "dropped_reports": 0, "undelivered_tail_reports": 0}
    times = [float(r["timeMs"]) for r in reports]
    if any(b <= a for a, b in zip(times[:-1], times[1:], strict=True)):
        raise ValueError("reports must have strictly increasing source timestamps")
    queue = deque()
    dropped_lines = dropped_reports = 0
    next_status, next_post = times[0], times[0] + 4000
    posts = []

    def enqueue(item):
        nonlocal dropped_lines, dropped_reports
        if len(queue) >= QUEUE_DEPTH:
            old = queue.popleft()
            dropped_lines += 1
            dropped_reports += old is not None
        queue.append(item)

    for i, now in enumerate(times):
        while next_status <= now:
            enqueue(None)
            next_status += 1000
        enqueue(i)
        if now < next_post:
            continue
        batch = [queue.popleft() for _ in range(min(MAX_LINES, len(queue)))]
        posts.append(Post(now, [i for i in batch if i is not None], len(batch)))
        next_post = now + interval_ms
    return posts, {"dropped_lines": dropped_lines, "dropped_reports": dropped_reports,
                   "undelivered_tail_reports": sum(i is not None for i in queue)}


def raw_uplink(reports):
    return np.asarray([[*np.log1p(r["amplitude"]), r.get("jitter", 0), r.get("jitterSlow", 0),
                        float("jitterSlow" in r)] for r in reports], np.float32)


def post_windows(records, owners, starts, plain_a):
    """Pair one 25-report post with a primary-grid 10 s window containing it.

    The earliest primary-grid start at/after post_time-10 s is used, provided
    the entire delivered block lies inside. Subsequent posts are ~10 s apart;
    no 2.5 s-overlapping A25 copies are manufactured. All three arms train and
    test on these SAME window ids. Normalize A25/A50m using observed reports
    only, so dropped amplitudes never affect their scalar normalization.
    """
    candidates, a25, a50m, selected_slots, audit, delivered = [], [], [], {}, [], {}
    for owner, record in enumerate(records):
        reports = read_reports(record)
        times = np.asarray([r["timeMs"] for r in reports])
        raw = raw_uplink(reports)
        posts, metadata = simulate_queue(reports)
        delivered[owner] = sorted({i for post in posts for i in post.report_indices})
        available = np.flatnonzero(owners == owner)
        used = set()
        kept, rejected = 0, 0
        for post in posts:
            pi = np.asarray(post.report_indices, int)
            if len(pi) != 25 or np.any(np.diff(pi) != 1) or np.any(np.diff(times[pi]) != 200):
                rejected += 1
                continue
            possible = available[(starts[available] >= post.time_ms - 10000) &
                                 (starts[available] <= times[pi[0]]) & (starts[available] + 10000 > times[pi[-1]])]
            if not len(possible):
                rejected += 1
                continue
            wi = int(possible[0])
            if wi in used:
                raise ValueError("two posts mapped to one primary window")
            first = np.searchsorted(times, starts[wi])
            slots = pi - first
            grid = times[first:first + 50]
            if len(grid) != 50 or np.any(np.diff(grid) != 200) or np.any(slots < 0) or np.any(slots >= 50):
                rejected += 1
                continue
            observed = normalize_window(raw[pi], 8)
            masked = np.zeros((50, 12), np.float32)
            masked[slots, :11] = observed
            masked[slots, 11] = 1
            candidates.append(wi)
            a25.append(observed)
            a50m.append(masked)
            selected_slots[wi] = slots
            used.add(wi)
            kept += 1
        audit.append({"recording": record.id, **metadata, "posts": len(posts), "paired_25_report_posts": kept,
                      "rejected_posts": rejected, "delivered_report_counts": [len(p.report_indices) for p in posts]})
    order = np.argsort(candidates)
    indices = np.asarray(candidates, int)[order]
    return {"indices": indices, "A": plain_a[indices],
            "A25": np.asarray(a25, np.float32).reshape(-1, 25, 11)[order],
            "A50m": np.asarray(a50m, np.float32).reshape(-1, 50, 12)[order],
            "slots": selected_slots, "audit": audit, "delivered": delivered}

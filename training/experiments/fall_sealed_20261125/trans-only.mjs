import { readFileSync } from 'node:fs';
const clips = JSON.parse(readFileSync(process.argv[2], 'utf8'));
function best(clip) { // strongest upright->down transition: returns min gap and max head drop
  let bestDrop = 0, bestGap = 99, bestTilt = 0;
  for (const steps of clip.tracks) for (const s of steps) {
    if (!s.long) continue;
    const L = s.long;
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const u = L[i], d = L[j];
      if (u.tilt > 35) continue;
      const gap = d.t - u.t; if (gap > 3) continue;
      const drop = (d.headY - u.headY) / Math.max(1, u.h);
      const isDown = d.tilt >= 50 || d.aspect <= 1.0;
      if (isDown && drop > bestDrop) { bestDrop = drop; bestGap = gap; bestTilt = d.tilt; }
    }
  }
  return { bestDrop, bestGap };
}
const rows = clips.map((c) => ({ id: c.id, truth: c.truth, src: c.source, ...best(c) }));
for (const th of [0.2, 0.3, 0.4, 0.5]) for (const gap of [1.5, 2, 3]) {
  const hit = (r) => r.bestDrop >= th && r.bestGap <= gap;
  const f = rows.filter((r) => r.truth === 'falling'), n = rows.filter((r) => r.truth !== 'falling');
  const fp = n.filter(hit);
  console.log(th, gap, 'tp', f.filter(hit).length, '/', f.length, 'fp', fp.length, '/', n.length, fp.map((r) => r.id.slice(0, 28) + ':' + r.truth).slice(0, 8).join(' '));
}

'use client';

import { useEffect, useRef, useState } from 'react';
import type { MonitorSnapshot } from '../lib/wifi-sensing/monitor';
import { scoreRecognitionTrial, type RecognitionTrial, type RoomTruth } from './wifi-recognition-trial';

const MAX_TRIAL_MS = 10 * 60_000;
const pct = (n: number | null) => n === null ? 'chưa đủ mẫu' : `${Math.round(n * 100)}%`;

/** Records actual paired-board batches and operator labels locally. Simulation cannot enter this path. */
export default function WifiRecognitionTrialPanel({ device }: { device: string }) {
  const recording = useRef<RecognitionTrial | null>(null);
  const [trial, setTrial] = useState<RecognitionTrial | null>(null);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let cursor = 0;
    const poll = async () => {
      const current = recording.current;
      if (!current || controller.signal.aborted) return;
      const now = Date.now();
      if (now - current.startedAt >= MAX_TRIAL_MS) {
        current.endedAt = now; setTrial({ ...current }); setActive(false); return;
      }
      try {
        const responses = await Promise.all([
          fetch(`/api/wifi-sensing/stream?device=${encodeURIComponent(device)}&after=${cursor}`, { cache: 'no-store', signal: controller.signal }),
          fetch('/api/wifi-sensing/monitor', { cache: 'no-store', signal: controller.signal }),
        ]);
        if (responses.some(r => !r.ok)) throw new Error('Không đọc được board thật. Kiểm tra phiên đăng nhập và kết nối.');
        const [stream, monitors] = await Promise.all(responses.map(r => r.json())) as [
          { batches: RecognitionTrial['batches'] }, { monitors: MonitorSnapshot[] },
        ];
        if (controller.signal.aborted) return;
        for (const batch of stream.batches) {
          cursor = Math.max(cursor, batch.id);
          if (batch.receivedAt >= current.startedAt) current.batches.push(batch);
        }
        const snapshot = monitors.monitors.find(m => m.deviceId === device);
        if (snapshot?.updatedAt !== null && snapshot?.updatedAt !== undefined
          && snapshot.updatedAt >= current.startedAt && !current.observations.some(o => o.updatedAt === snapshot.updatedAt)) {
          current.observations.push({ updatedAt: snapshot.updatedAt, state: snapshot.state, presence: snapshot.presence,
            sensedAt: snapshot.sensedAt, motion: snapshot.motion, calibrated: snapshot.calibrated, emptyReferenceAt: snapshot.emptyReferenceAt });
        }
        setTrial({ ...current }); setElapsed(Math.floor((now - current.startedAt) / 1000)); setError('');
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Không đọc được board.');
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, device]);

  const start = async () => {
    setStarting(true);
    try {
      const response = await fetch('/api/wifi-sensing/monitor', { method: 'PATCH', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device, trial: true }) });
      if (!response.ok) {
        const body = await response.json() as { error?: string };
        throw new Error(body.error || 'Chưa bắt đầu được lượt thử.');
      }
      const value: RecognitionTrial = { version: 1, device, startedAt: Date.now(), endedAt: null,
        truthSource: 'operator', marks: [], observations: [], batches: [] };
      recording.current = value; setTrial(value); setElapsed(0); setActive(true); setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Chưa bắt đầu được lượt thử.'); }
    finally { setStarting(false); }
  };
  const label = (truth: RoomTruth) => {
    const value = recording.current;
    if (!value) return;
    // Empty label starts after time to leave. The operator must really leave; no automatic empty inference.
    if (truth === 'empty') value.marks.push({ truth: 'unknown', at: Date.now() });
    value.marks.push({ truth, at: Date.now() + (truth === 'empty' ? 15_000 : 0) }); setTrial({ ...value });
  };
  const stop = () => {
    if (recording.current) { recording.current.endedAt = Date.now(); setTrial({ ...recording.current }); }
    setActive(false);
  };
  const download = () => {
    if (!trial) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ ...trial, summary: scoreRecognitionTrial(trial) }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `wifi-trial-${trial.startedAt}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const score = trial && scoreRecognitionTrial(trial);
  return <section className="wifi-monitor" aria-label="Kiểm chứng Wi-Fi tại phòng">
    <p className="eyebrow">KIỂM CHỨNG TẠI PHÒNG · BOARD THẬT</p>
    <p>Văn phòng luôn có người: nền 1 phút → đi lại 1 phút → ngồi yên 3 phút → nền 1 phút → ngồi yên 3 phút → đi lại 1 phút (lặp xen kẽ để thời gian không thay cho nhãn; xem docs/wifi-trial-recording.md).
      Chỉ chọn phòng trống khi mọi người thực sự đã ra ngoài; bạn có 15 giây để rời đi sau khi bấm nhãn đó.</p>
    <p>Ngồi yên được chấm sau 130 giây để loại thời gian giữ hiện diện. Dữ liệu mất hoặc chưa hiệu chuẩn không được tính là phòng trống.
      Người khác vẫn có thể làm CSI báo hiện diện lúc bạn ngồi yên, nên kết quả chưa tách riêng được bạn.
      Bản ghi và nhãn lưu trong tab này để tải về; đóng tab sẽ mất bản ghi. Cần tắt canh gác trước khi ghi thử.</p>
    <div className="wifi-actions">
      {!active ? <button type="button" disabled={starting} onClick={() => void start()}>{starting ? 'Đang bắt đầu…' : 'Bắt đầu ghi kiểm chứng'}</button> : <>
        <button type="button" onClick={() => label('background')}>Tôi ở xa board · chỉ còn nền văn phòng</button>
        <button type="button" onClick={() => label('empty')}>Phòng sẽ trống sau 15 giây</button>
        <button type="button" onClick={() => label('walking')}>Đang có người đi lại</button>
        <button type="button" onClick={() => label('still')}>Bắt đầu ngồi yên</button>
        <button type="button" onClick={stop}>Dừng ghi ({elapsed}s)</button>
      </>}
      {trial && !active && <button type="button" onClick={download}>Tải bản ghi CSI + nhãn + kết quả</button>}
    </div>
    {active && <small>Nhãn gần nhất: {trial?.marks.at(-1)?.truth ?? 'chưa chọn'} · {trial?.batches.length ?? 0} lô CSI thật.</small>}
    {score && <p>Báo có người khi phòng trống: {pct(score.falsePresence)} ({score.byTruth.empty.samples} mẫu).
      {' '}Thấy chuyển động khi đi lại: {pct(score.walkingRecall)} ({score.byTruth.walking.samples} mẫu).
      {' '}CSI hiện diện khi bạn ngồi yên quá 2 phút: {pct(score.stillRecall)} ({score.byTruth.still.samples} mẫu, gồm ảnh hưởng người khác).
      {' '}Chuyển động lúc chỉ có nền văn phòng: {pct(score.backgroundMotion)} ({score.byTruth.background.samples} mẫu).
      {' '}{score.unusable} mẫu không dùng được. Độ phủ CSI: {pct(score.signal.coverage)}, khoảng mất dài nhất {(score.signal.longestGapMs / 1000).toFixed(1)}s.
      {' '}Đây là phép thử tại chỗ theo nhãn bạn khai, chưa phải chứng nhận độ chính xác.</p>}
    {error && <p className="wifi-error">{error}</p>}
  </section>;
}

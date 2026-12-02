'use client';

import { useState } from 'react';

export type KnownPersonSummary = Readonly<{ id: string; name: string; samples: number; bodySamples: number; legacySamples?: number; consentAt: string }>;

export type VideoCapture = { embeddings: number[][]; bodyEmbeddings: number[][]; reason: string | null };

type Props = Readonly<{
  people: readonly KnownPersonSummary[];
  running: boolean;
  status: string;
  /** Embedding of the clearest face in the current camera frame, or the reason there is none. */
  captureFromCamera: () => Promise<{ embedding: number[] | null; reason: string | null }>;
  captureFromFile: (file: File) => Promise<{ embedding: number[] | null; reason: string | null }>;
  /** About 10 s of the live camera: face and body samples of the one person in view. */
  captureVideo: (onProgress: (text: string) => void) => Promise<VideoCapture>;
  onEnroll: (input: { name: string; consentNote: string; embeddings: number[][]; bodyEmbeddings: number[][] }) => Promise<string | null>;
  onAddSamples: (personId: string, embeddings: number[][], bodyEmbeddings: number[][]) => Promise<string | null>;
  onDelete: (personId: string) => Promise<string | null>;
}>;

const TARGET_SAMPLES = 5;
const MAX_FACE_SAMPLES = 12;
const MAX_BODY_SAMPLES = 24;

/** Enrol people by face and body (camera video, camera stills or photos), with
 * recorded consent; only embeddings are sent to the server, never a picture. */
export default function KnownPeoplePanel({ people, running, status, captureFromCamera, captureFromFile, captureVideo, onEnroll, onAddSamples, onDelete }: Props) {
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [note, setNote] = useState('');
  const [samples, setSamples] = useState<number[][]>([]);
  const [bodySamples, setBodySamples] = useState<number[][]>([]);
  const [target, setTarget] = useState<string>('new');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const addFaces = (faces: number[][]) => setSamples((previous) => [...previous, ...faces].slice(-MAX_FACE_SAMPLES));

  async function capture(source: () => Promise<{ embedding: number[] | null; reason: string | null }>) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await source();
      if (!result.embedding) setMessage(result.reason ?? 'Không lấy được khuôn mặt.');
      else {
        addFaces([result.embedding]);
        setMessage('Đã lấy 1 mẫu. Đổi góc mặt một chút rồi lấy tiếp để nhận diện tốt hơn.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function captureFiles(files: readonly File[]) {
    setBusy(true);
    setMessage(null);
    const chosen = files.slice(0, MAX_FACE_SAMPLES);
    const faces: number[][] = [];
    const problems: string[] = [];
    try {
      for (const file of chosen) {
        const result = await captureFromFile(file);
        if (result.embedding) faces.push(result.embedding);
        else problems.push(`${file.name}: ${result.reason ?? 'không lấy được khuôn mặt'}`);
      }
      addFaces(faces);
      setMessage(`Đã lấy ${faces.length}/${chosen.length} ảnh.${problems.length ? ` ${problems.slice(0, 3).join('; ')}` : ''}`);
    } finally {
      setBusy(false);
    }
  }

  async function recordVideo() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await captureVideo((text) => setMessage(text));
      addFaces(result.embeddings);
      if (result.bodyEmbeddings.length) setBodySamples((previous) => [...previous, ...result.bodyEmbeddings].slice(-MAX_BODY_SAMPLES));
      setMessage(result.reason
        ?? `Đã lấy ${result.embeddings.length} mẫu khuôn mặt và ${result.bodyEmbeddings.length} mẫu dáng người. Bấm Lưu.`);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const error = target === 'new'
        ? await onEnroll({ name: name.trim(), consentNote: note.trim(), embeddings: samples, bodyEmbeddings: bodySamples })
        : await onAddSamples(target, samples, bodySamples);
      if (error) setMessage(error);
      else {
        setMessage(target === 'new' ? `Đã đăng ký ${name.trim()}.` : 'Đã thêm mẫu.');
        setSamples([]);
        setBodySamples([]);
        setName('');
        setNote('');
        setConsent(false);
      }
    } finally {
      setBusy(false);
    }
  }

  const canSave = !busy && (target === 'new'
    ? samples.length > 0 && name.trim().length > 0 && consent
    : samples.length > 0 || bodySamples.length > 0);

  return (
    <section className="action-trial known-people" aria-labelledby="known-people-heading">
      <div className="action-trial-heading">
        <h3 id="known-people-heading">Người quen · nhận diện khuôn mặt và dáng người</h3>
      </div>
      <p className="action-trial-status">{status}</p>
      <p className="known-people-note">
        Cách tốt nhất: bấm <strong>Quay đăng ký 10 giây</strong>, một mình đứng trước camera, nhìn vào camera rồi xoay người
        một vòng. App lấy nhiều mẫu khuôn mặt và mẫu dáng người (vóc dáng, quần áo hôm nay). Trên camera, người này được gắn
        tên khi thấy rõ mặt (ít nhất 2 lần khớp), hoặc khi dáng người khớp rõ với mẫu hôm nay, kể cả lúc đông người hay quay
        lưng. Mẫu dáng người chỉ dùng trong 12 giờ (xoá sau 24 giờ) vì quần áo thay đổi; mỗi lần thấy mặt, app tự học lại
        dáng người của ngày đó. Người đã nhận ra không bị tính vào cảnh báo đông người. Cảnh báo của người đã nhận diện được
        gửi kèm tên, cách nhận diện, camera và thời gian. Chỉ lưu vector đặc trưng, không lưu ảnh.
      </p>
      {people.length > 0 && (
        <ul className="known-people-list">
          {people.map((person) => (
            <li key={person.id}>
              <span>
                <strong>{person.name}</strong> · {person.samples} mẫu mặt
                {person.bodySamples > 0 && ` · ${person.bodySamples} mẫu dáng người`}
                {person.samples === 0 && (person.legacySamples ?? 0) > 0 && (
                  <em className="known-people-rescan"> · cần quét lại (model khuôn mặt mới, mẫu cũ không dùng được)</em>
                )}
              </span>
              <button type="button" className="kp-button" disabled={busy}
                onClick={async () => {
                  if (!window.confirm(`Xoá ${person.name} và toàn bộ mẫu khuôn mặt, dáng người?`)) return;
                  setBusy(true);
                  const error = await onDelete(person.id);
                  setBusy(false);
                  setMessage(error ?? `Đã xoá ${person.name}.`);
                }}>Xoá</button>
            </li>
          ))}
        </ul>
      )}
      <div className="known-people-form">
        <label>
          Đăng ký cho
          <select value={target} onChange={(event) => setTarget(event.target.value)} disabled={busy}>
            <option value="new">Người mới</option>
            {people.map((person) => <option key={person.id} value={person.id}>Thêm mẫu cho {person.name}</option>)}
          </select>
        </label>
        {target === 'new' && (
          <>
            <label>Tên<input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} disabled={busy} /></label>
            <label className="known-people-consent">
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} disabled={busy} />
              Người này đã đồng ý cho lưu đặc trưng khuôn mặt và dáng người để nhận diện trên camera của tôi.
            </label>
            <label>Ghi chú đồng ý (tuỳ chọn)<input value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} disabled={busy} /></label>
          </>
        )}
        <div className="known-people-actions">
          <button type="button" className="kp-button kp-primary" disabled={busy || !running}
            title={running ? undefined : 'Bật camera trước'}
            onClick={() => void recordVideo()}>Quay đăng ký 10 giây</button>
          <button type="button" className="kp-button" disabled={busy || !running}
            title={running ? undefined : 'Bật camera trước'}
            onClick={() => capture(captureFromCamera)}>Chụp mẫu từ camera ({samples.length}/{TARGET_SAMPLES})</button>
          <label className="kp-button known-people-file">
            Tải ảnh lên (chọn được nhiều ảnh)
            <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} hidden multiple
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = '';
                if (files.length) void captureFiles(files);
              }} />
          </label>
          <button type="button" className="kp-button kp-primary" disabled={!canSave} onClick={() => void save()}>
            Lưu ({samples.length} mặt{bodySamples.length > 0 && `, ${bodySamples.length} dáng`})
          </button>
        </div>
        {message && <p className="known-people-message" role="status">{message}</p>}
      </div>
    </section>
  );
}

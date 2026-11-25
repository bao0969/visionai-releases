'use client';

import { useState, type RefObject } from 'react';
import { FACE_NAME_LIMIT, MAX_FACE_PROFILES } from './face-identities.ts';
import type { useFaceRecognition } from './use-face-recognition.ts';

export default function FaceRecognitionPanel({
  running,
  recognition,
  panelRef,
}: {
  running: boolean;
  recognition: ReturnType<typeof useFaceRecognition>;
  panelRef: RefObject<HTMLDetailsElement | null>;
}) {
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const { enabled, changeEnabled, modelStatus, scanStatus, live, profiles, enrolling, notice } = recognition;
  const ready = enabled && running && modelStatus === 'ready';
  const status = !enabled ? 'Đang tắt' : !running ? 'Chờ bật camera'
    : modelStatus === 'loading' ? 'Đang tải model'
      : modelStatus === 'error' ? 'Lỗi model' : 'Đang bật';
  const names = new Map(profiles.map((profile) => [profile.id, profile.name]));

  return (
    <details id="face-registration" ref={panelRef} className="fold fold-inline face-panel">
      <summary>Hồ sơ khuôn mặt của bản cũ <span className={ready ? 'fold-state on' : 'fold-state'}>{status}</span></summary>
      <div className="fold-body">
        <label className="face-checkbox">
          <input type="checkbox" checked={enabled} onChange={(event) => changeEnabled(event.target.checked)} />
          Bật nhận diện khuôn mặt
        </label>
        <p className="face-note">Hồ sơ tên và mẫu khuôn mặt được lưu trong trình duyệt này. Tên chỉ hiện trên màn hình trực tiếp.</p>
        {ready && <p className="face-note">{
          scanStatus === 'waiting' ? 'Đang chờ camera gửi khung hình mới.'
            : scanStatus === 'none' ? 'Chưa thấy khuôn mặt. Nhìn thẳng vào camera và giữ đủ sáng.'
              : scanStatus === 'distant' ? 'Đã thấy khuôn mặt. Đưa mặt gần hơn hoặc ra khỏi mép khung.'
                : `Đã thấy ${live.length} khuôn mặt. Chọn Quét và đăng ký để lấy mẫu mới.`
        }</p>}
        {ready && (
          <form className="face-enroll" onSubmit={(event) => {
            event.preventDefault();
            if (!consent) return;
            recognition.enroll(name);
            setConsent(false);
          }}>
            <label htmlFor="face-profile-name">Tên hiển thị</label>
            <input id="face-profile-name" className="face-name-input" type="text" value={name}
              onChange={(event) => setName(event.target.value)} maxLength={FACE_NAME_LIMIT}
              autoComplete="off" required disabled={enrolling} />
            <label className="face-checkbox">
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)}
                required disabled={enrolling} />
              Người được quét đồng ý lưu mẫu khuôn mặt.
            </label>
            <div>
              {enrolling
                ? <button type="button" onClick={() => recognition.cancelEnrollment('Đã hủy quét.')}>Hủy quét</button>
                : <button type="submit" disabled={!consent || !name.trim() || profiles.length >= MAX_FACE_PROFILES}>Quét và đăng ký</button>}
            </div>
          </form>
        )}
        {notice && <p className="face-note" role="status">{notice}</p>}
        {ready && live.length > 0 && (
          <div>
            <h3>Đang thấy trên camera</h3>
            <ul className="face-people">
              {live.map((person) => (
                <li key={person.trackId}>
                  <strong>{(person.profileId && names.get(person.profileId)) || `Chưa xác định · Người #${person.trackId}`}</strong>
                  <span>{person.behavior}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {profiles.length > 0 && (
          <div>
            <h3>Hồ sơ đã đăng ký ({profiles.length})</h3>
            <ul className="face-people">
              {profiles.map(({ id, name }) => (
                <li key={id}>
                  <span>{name}</span>
                  <button type="button" aria-label={`Xóa hồ sơ ${name}`} onClick={() => recognition.remove(id)}>Xóa</button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

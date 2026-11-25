'use client';

import { FormEvent, useEffect, useState } from 'react';
import { desktopBridge } from '../desktop-camera';
import styles from './login.module.css';

export default function LoginPage() {
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('expired') === '1') {
      const timer = window.setTimeout(() => setError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'), 0);
      return () => window.clearTimeout(timer);
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      const form = new FormData(event.currentTarget);
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password: form.get('password') }),
      });

      if (response.ok) {
        window.location.replace('/');
        return;
      }

      const result = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(result?.error || 'Không thể đăng nhập. Vui lòng thử lại.');
    } catch {
      setError('Không kết nối được máy chủ. Hãy kiểm tra mạng rồi thử lại.');
    } finally {
      setSubmitting(false);
    }
  }

  async function openDesktop() {
    setError('');
    setSubmitting(true);
    try {
      const openSession = desktopBridge()?.openLocalSession;
      if (!openSession) throw new Error('Mở VisionAI bằng lối tắt trên màn hình Desktop.');
      await openSession();
      window.location.replace('/');
    } catch {
      setError('Không mở được phiên cục bộ. Hãy mở lại VisionAI từ màn hình Desktop.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className={styles.page}>
      <section className={styles.panel}>
        <div className={styles.intro}>
          <div>
            <p className={styles.eyebrow}>VisionAI · Control Desk</p>
            <h1>Trung tâm giám sát camera</h1>
            <p className={styles.description}>Video trực tiếp, trạng thái nhận diện và cảnh báo trên cùng một màn hình.</p>
          </div>
          <ul className={styles.features}>
            <li>Webcam, camera RTSP/ONVIF qua ứng dụng Desktop, hoặc Imou Cloud</li>
            <li>Nhận diện chạy trên trình duyệt hoặc máy tính đang mở trang</li>
            <li>Cảnh báo kèm ảnh bằng chứng, lưu trên máy chủ VisionAI</li>
          </ul>
        </div>

        <div className={styles.formArea}>
          <div className={styles.logo}>V</div>
          <h2>VisionAI</h2>
          <p className={styles.caption}>Đăng nhập vào trung tâm điều khiển</p>

          {process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL === '1' ? (
            <div className={styles.form}>
              {error && <div className={styles.error} role="alert">{error}</div>}
              <button type="button" onClick={openDesktop} disabled={submitting}>
                {submitting ? 'Đang mở…' : 'Mở VisionAI trên máy này'}
              </button>
              <p className={styles.secure}>Phiên dùng tài khoản Windows đang chạy ứng dụng.</p>
            </div>
          ) : (
          <form onSubmit={submit} className={styles.form}>
            {error && <div className={styles.error}>! <span>{error}</span></div>}
            <label htmlFor="password">Mật khẩu</label>
            <input id="password" name="password" type="password" required autoFocus autoComplete="current-password" placeholder="Nhập mật khẩu" />
            <button type="submit" disabled={submitting}>{submitting ? 'Đang xác thực…' : 'Đăng nhập'}</button>
          </form>
          )}

          {process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL !== '1' &&
            <p className={styles.secure}>Kết nối HTTPS bảo mật • Phiên tự hết hạn sau 30 phút</p>}
        </div>
      </section>
    </main>
  );
}

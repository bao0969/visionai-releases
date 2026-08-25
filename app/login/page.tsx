'use client';

import { FormEvent, useEffect, useState } from 'react';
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

  return (
    <main className={styles.page}>
      <section className={styles.panel}>
        <div className={styles.intro}>
          <div>
            <p className={styles.eyebrow}>VISION INTELLIGENCE</p>
            <h1>An toàn bắt đầu<br />từ việc nhìn thấy.</h1>
            <p className={styles.description}>Giám sát tư thế, điện thoại và dấu hiệu nguy hiểm trong thời gian thực.</p>
          </div>
          <div className={styles.features}>
            <p><span>⚡</span>Nhận diện thời gian thực</p>
            <p><span>◆</span>Dữ liệu camera không rời thiết bị</p>
            <p><span>▥</span>Lịch sử cảnh báo riêng tư</p>
          </div>
        </div>

        <div className={styles.formArea}>
          <div className={styles.logo}>V</div>
          <h2>Vision<span>AI</span></h2>
          <p className={styles.caption}>Đăng nhập vào trung tâm điều khiển</p>

          <form onSubmit={submit} className={styles.form}>
            {error && <div className={styles.error}>! <span>{error}</span></div>}
            <label htmlFor="password">MẬT KHẨU</label>
            <input id="password" name="password" type="password" required autoFocus autoComplete="current-password" placeholder="Nhập mật khẩu" />
            <button type="submit" disabled={submitting}>{submitting ? 'Đang xác thực…' : 'Đăng nhập'}</button>
          </form>

          <p className={styles.secure}>Kết nối HTTPS bảo mật • Phiên tự hết hạn sau 30 phút</p>
        </div>
      </section>
    </main>
  );
}

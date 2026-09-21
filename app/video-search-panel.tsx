'use client';

/* eslint-disable @next/next/no-img-element -- Snapshot URLs are runtime/private sources that must not be proxied through the Next image optimizer. */

import { FormEvent, useEffect, useState } from 'react';
import { operatorMessage } from './inference-error';

const SEARCH_HISTORY_KEY = 'visionai-video-search-history-v1';
const LEGACY_ALERT_HISTORY_KEY = 'visionguard-web-alerts-v1';
const LEGACY_IMPORT_SESSION_KEY = 'visionai-legacy-alert-imported-v1';
const EXAMPLE_QUERY = 'Tìm người mặc áo đỏ ở cổng từ 14h đến 16h';

type ParsedQuery = {
  objectType?: string;
  attributes: Record<string, string | number>;
  zoneOrCamera?: string;
  startTime?: string;
  endTime?: string;
  count?: number;
};
type SearchResult = {
  camera_id: string; camera_name?: string; timestamp: string; object_id: string; object_type?: string;
  label?: string; attributes?: Record<string, string | number>; zone?: string; confidence: number;
  snapshot_url: string | null; clip_url: string | null; note?: string;
};
type SearchResponse = { query: string; parsed_query: ParsedQuery; total_results: number; results: SearchResult[] };

function displayTime(value?: string) {
  if (!value) return 'Mọi thời điểm';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
  }).format(new Date(value));
}

export default function VideoSearchPanel() {
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const restoreTimer = window.setTimeout(() => {
      try {
        const saved = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
        setHistory(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string').slice(0, 8) : []);
      } catch { setHistory([]); }
    }, 0);
    return () => window.clearTimeout(restoreTimer);
  }, []);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(LEGACY_IMPORT_SESSION_KEY)) return;
      sessionStorage.setItem(LEGACY_IMPORT_SESSION_KEY, '1');
      const saved = JSON.parse(localStorage.getItem(LEGACY_ALERT_HISTORY_KEY) || '[]');
      if (!Array.isArray(saved) || saved.length === 0) return;
      void (async () => {
        try {
          for (let index = 0; index < saved.length; index += 200) {
            await fetch('/api/video-events/import', {
              method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(saved.slice(index, index + 200)),
            });
          }
        } catch { /* Legacy indexing must never affect the dashboard. */ }
      })();
    } catch { /* Legacy history is optional and remains untouched. */ }
  }, []);

  async function search(searchQuery: string) {
    const cleanQuery = searchQuery.trim();
    if (!cleanQuery || searching) return;
    setSearching(true);
    setError('');
    try {
      const request = await fetch('/api/video-search', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: cleanQuery }),
      });
      const data = await request.json() as SearchResponse & { error?: string };
      if (!request.ok) throw new Error(data.error || 'Không thể tìm kiếm lúc này.');
      setResponse(data);
      const next = [cleanQuery, ...history.filter((item) => item !== cleanQuery)].slice(0, 8);
      setHistory(next);
      try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next)); } catch { /* History is optional. */ }
    } catch (reason) {
      setError(operatorMessage(reason, 'Không thể tìm kiếm lúc này.'));
    } finally { setSearching(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void search(query);
  }

  const parsed = response?.parsed_query;
  return (
    <section className="video-search-card">
      <div className="video-search-heading">
        <div><p className="eyebrow">TÌM KIẾM BẰNG NGÔN NGỮ TỰ NHIÊN</p><h2>AI Video Search</h2></div>
        <span>ẢNH SỰ KIỆN</span>
      </div>
      <form className="video-search-form" onSubmit={submit}>
        <input value={query} maxLength={500} onChange={(event) => setQuery(event.target.value)} placeholder="Mô tả người, xe, vị trí và thời gian cần tìm…" aria-label="Nội dung tìm kiếm video" />
        <button type="submit" disabled={searching || !query.trim()}>{searching ? 'Đang tìm…' : 'Tìm kiếm'}</button>
      </form>
      <p className="video-search-hint">Ví dụ: <button type="button" onClick={() => setQuery(EXAMPLE_QUERY)}>{EXAMPLE_QUERY}</button></p>

      {parsed && (
        <div className="parsed-search">
          <strong>Đang tìm kiếm:</strong>
          <span>Đối tượng: {parsed.objectType || 'Tất cả'}</span>
          <span>Thuộc tính: {Object.entries(parsed.attributes).map(([key, value]) => `${key}: ${value}`).join(', ') || 'Bất kỳ'}</span>
          <span>Vị trí: {parsed.zoneOrCamera || 'Tất cả camera'}</span>
          <span>Thời gian: {parsed.startTime ? `${displayTime(parsed.startTime)} đến ${displayTime(parsed.endTime)}` : 'Mọi thời điểm'}</span>
        </div>
      )}
      {error && <p className="video-search-error" role="alert">{error}</p>}

      {response && response.results.length > 0 && (
        <div className="video-search-results">
          {response.results.map((item) => (
            <article key={item.object_id}>
              {item.snapshot_url ? <img src={item.snapshot_url} alt={`Sự kiện tại ${item.camera_name || item.camera_id}`} /> : <div className="result-no-image">Không có ảnh</div>}
              <div className="result-body">
                <div className="result-title"><strong>{item.camera_name || item.camera_id}</strong><time>{displayTime(item.timestamp)}</time></div>
                <p>{item.label || item.object_type || 'Sự kiện nhận diện'}</p>
                <dl>
                  <div><dt>Đối tượng</dt><dd>{item.object_type || 'event'}</dd></div>
                  <div><dt>Thuộc tính</dt><dd>{Object.values(item.attributes || {}).join(', ') || '—'}</dd></div>
                  <div><dt>Tin cậy</dt><dd>{Math.round(item.confidence * 100)}%</dd></div>
                </dl>
                <div className="result-actions">
                  <button type="button" disabled={!item.clip_url} title={item.note}>{item.clip_url ? 'Phát clip' : 'Chưa hỗ trợ'}</button>
                  <button type="button" onClick={() => document.querySelector('.camera-card')?.scrollIntoView({ behavior: 'smooth' })}>Mở camera</button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {response && response.results.length === 0 && (
        <div className="video-search-empty">
          <strong>Không tìm thấy sự kiện phù hợp.</strong>
          <p>Hãy thử mở rộng khoảng thời gian, bỏ bớt màu sắc hoặc chọn tất cả camera.</p>
        </div>
      )}
      {history.length > 0 && (
        <div className="video-search-history"><strong>Tìm kiếm gần đây</strong>{history.map((item) => <button type="button" key={item} onClick={() => { setQuery(item); void search(item); }}>{item}</button>)}</div>
      )}
    </section>
  );
}

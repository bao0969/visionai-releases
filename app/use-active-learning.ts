'use client';

/**
 * The dashboard's end of the active-learning side channel.
 *
 * All of it lives here rather than in app/page.tsx, which is 2,000 lines for
 * reasons this would only add to. The page gets one hook and one panel; this
 * module owns the collector state, the queue it displays, and the three network
 * calls the panel needs.
 *
 * Everything the inference loop calls is fail-soft. `collect` returns void, is
 * never awaited, and cannot reject: a dataset sample is not worth one frame of
 * monitoring, and an exception escaping into the loop would cost exactly that.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  collectFromFrame,
  createActiveLearningState,
  submitCandidates,
  type FrameCollectionInput,
} from './active-learning';
import type { CandidateSample, ReviewerStatus } from '../lib/ai-review/candidate';

export type CandidateCountsView = Readonly<Record<string, number>>;

const EMPTY_COUNTS: CandidateCountsView = Object.freeze({ pending: 0, accepted: 0, rejected: 0, ignored: 0 });

type QueueSnapshot = Readonly<{
  candidates: readonly CandidateSample[];
  counts: CandidateCountsView;
  notice: string;
}>;

/**
 * Read the queue. Deliberately outside the hook and holding no state: the mount
 * effect and the refresh button then share one implementation, and the state
 * updates happen in the caller's own async continuation rather than in an effect
 * body, so an unmounted panel cannot be written to.
 *
 * A failure to *read* the queue is worth telling the operator about, unlike a
 * failure to write one sample. Neither harms detection.
 */
async function loadQueue(): Promise<QueueSnapshot> {
  try {
    const response = await fetch('/api/ai-review/candidates?limit=40&order=priority', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) {
      return {
        candidates: [],
        counts: EMPTY_COUNTS,
        notice: response.status === 401
          ? 'Phiên đăng nhập đã hết hạn nên không đọc được hàng đợi duyệt.'
          : 'Chưa đọc được hàng đợi duyệt từ máy chủ.',
      };
    }
    const payload = await response.json() as { candidates?: CandidateSample[]; counts?: CandidateCountsView };
    return { candidates: payload.candidates ?? [], counts: payload.counts ?? EMPTY_COUNTS, notice: '' };
  } catch {
    return { candidates: [], counts: EMPTY_COUNTS, notice: 'Chưa đọc được hàng đợi duyệt từ máy chủ.' };
  }
}

export function useActiveLearning(enabled = true) {
  const stateRef = useRef(createActiveLearningState());
  const inFlightRef = useRef(false);
  const [candidates, setCandidates] = useState<readonly CandidateSample[]>([]);
  const [counts, setCounts] = useState<CandidateCountsView>(EMPTY_COUNTS);
  const [notice, setNotice] = useState('');
  const [collectorState, setCollectorState] = useState('chưa thu thập mẫu nào');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [correctedLabels, setCorrectedLabels] = useState<Record<string, string>>({});

  const applyQueue = useCallback((snapshot: QueueSnapshot) => {
    setCandidates(snapshot.candidates);
    setCounts(snapshot.counts);
    setNotice(snapshot.notice);
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    applyQueue(await loadQueue());
  }, [applyQueue, enabled]);

  // One read on mount, so the panel shows the backlog a previous session
  // collected instead of looking empty until someone presses a button. A read:
  // it starts no camera work and touches no production state. The cancel flag
  // keeps a slow response from writing to a panel that has gone away.
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void loadQueue().then((snapshot) => { if (!cancelled) applyQueue(snapshot); });
    return () => { cancelled = true; };
  }, [applyQueue, enabled]);

  /**
   * Grade this frame and store whatever the policy lets through.
   *
   * Returns nothing and throws nothing. The one `await` is inside a promise the
   * caller never sees, so the inference loop is not slowed by the network, and
   * `inFlightRef` keeps a slow round trip from queueing one batch per frame
   * behind it.
   */
  const collect = useCallback((
    input: FrameCollectionInput,
    captureThumbnail: () => string | undefined,
  ) => {
    if (!enabled) return;
    // Checked before the policy runs, not after. Grading first and then
    // discarding the result would mark those samples as collected in the
    // cooldown state and never send them, so a slow round trip would silently
    // spend the per-key cap on rows that do not exist.
    if (inFlightRef.current) return;
    try {
      const result = collectFromFrame(stateRef.current, input);
      stateRef.current = result.state;
      if (!result.requests.length) return;
      inFlightRef.current = true;
      void submitCandidates(result.requests, { captureThumbnail })
        .then((report) => {
          if (report.stored) {
            setCollectorState(`đã lưu ${report.stored} mẫu gần nhất`);
          } else if (report.failed) {
            // Named, not hidden: a collector that has stored nothing all shift
            // should not look the same as one that had nothing to store.
            setCollectorState(`không lưu được ${report.failed} mẫu`);
          }
        })
        .catch(() => setCollectorState('bộ thu thập gặp lỗi · nhận diện vẫn chạy'))
        .finally(() => { inFlightRef.current = false; });
    } catch {
      // A bug in the selector, the policy or this hook must not reach the
      // inference loop. Production detection is not allowed to depend on any of
      // it being correct.
      inFlightRef.current = false;
      setCollectorState('bộ thu thập gặp lỗi · nhận diện vẫn chạy');
    }
  }, [enabled]);

  const review = useCallback(async (id: string, status: ReviewerStatus) => {
    if (!enabled) return;
    setBusyId(id);
    try {
      const correctedLabel = correctedLabels[id]?.trim();
      const response = await fetch(`/api/ai-review/candidates/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        // Only sent on a rejection. The server refuses it elsewhere, and sending
        // it anyway would be asking to be refused.
        body: JSON.stringify({ status, ...(status === 'rejected' && correctedLabel ? { correctedLabel } : {}) }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string };
        setNotice(payload.error || 'Không lưu được kết quả duyệt.');
        return;
      }
      setCorrectedLabels((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      await refresh();
    } catch {
      setNotice('Không lưu được kết quả duyệt.');
    } finally {
      setBusyId(null);
    }
  }, [correctedLabels, enabled, refresh]);

  /** Download the reviewed rows. The server decides what is exportable; this
   * only saves the file it returns. */
  const exportDataset = useCallback(async () => {
    if (!enabled) return;
    try {
      const response = await fetch('/api/ai-review/export', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) {
        setNotice('Không xuất được dữ liệu đã duyệt.');
        return;
      }
      const content = await response.text();
      if (!content) {
        setNotice('Chưa có mẫu nào đã được duyệt để xuất.');
        return;
      }
      const blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `visionai-candidates-${new Date().toISOString().slice(0, 10)}.jsonl`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch {
      setNotice('Không xuất được dữ liệu đã duyệt.');
    }
  }, [enabled]);

  const setCorrectedLabel = useCallback((id: string, value: string) => {
    setCorrectedLabels((previous) => ({ ...previous, [id]: value }));
  }, []);

  return {
    candidates,
    counts,
    notice,
    collectorState,
    busyId,
    correctedLabels,
    collect,
    refresh,
    review,
    exportDataset,
    setCorrectedLabel,
  };
}

'use client';

/**
 * The dashboard's end of the model lab.
 *
 * Read-mostly: one GET for the whole view, one PATCH per operator decision.
 * Nothing here starts training, and there is no code path to promotion — the
 * API refuses it and this hook has no action that would ask.
 */

import { useCallback, useEffect, useState } from 'react';
import type { ModelCandidate, TrainingJob } from '../lib/ai-review/candidate-registry';

export type LabAction = 'benchmark_passed' | 'benchmark_failed' | 'shadow' | 'approve' | 'reject';

type LabSnapshot = Readonly<{
  jobs: readonly TrainingJob[];
  candidates: readonly ModelCandidate[];
  trainTrigger: Readonly<{ start: boolean; reason: string }> | null;
  notice: string;
}>;

const EMPTY: LabSnapshot = Object.freeze({ jobs: [], candidates: [], trainTrigger: null, notice: '' });

/** Outside the hook and stateless, so the mount effect and the refresh button
 * share one implementation and state updates happen in the caller's own async
 * continuation rather than in an effect body. */
async function loadLab(): Promise<LabSnapshot> {
  try {
    const response = await fetch('/api/model-lab', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) {
      return { ...EMPTY, notice: 'Chưa đọc được trạng thái phòng thí nghiệm mô hình.' };
    }
    const payload = await response.json() as Partial<LabSnapshot>;
    return {
      jobs: payload.jobs ?? [],
      candidates: payload.candidates ?? [],
      trainTrigger: payload.trainTrigger ?? null,
      notice: '',
    };
  } catch {
    return { ...EMPTY, notice: 'Chưa đọc được trạng thái phòng thí nghiệm mô hình.' };
  }
}

export function useModelLab(enabled = true) {
  const [snapshot, setSnapshot] = useState<LabSnapshot>(EMPTY);
  const [busyId, setBusyId] = useState<string | null>(null);

  const apply = useCallback((next: LabSnapshot) => setSnapshot(next), []);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    apply(await loadLab());
  }, [apply, enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void loadLab().then((next) => { if (!cancelled) apply(next); });
    return () => { cancelled = true; };
  }, [apply, enabled]);

  const act = useCallback(async (candidateId: string, action: LabAction) => {
    if (!enabled) return;
    setBusyId(candidateId);
    try {
      const response = await fetch(`/api/model-lab/candidates/${encodeURIComponent(candidateId)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string };
        setSnapshot((previous) => ({ ...previous, notice: payload.error || 'Không thực hiện được thao tác.' }));
        return;
      }
      await refresh();
    } catch {
      setSnapshot((previous) => ({ ...previous, notice: 'Không thực hiện được thao tác.' }));
    } finally {
      setBusyId(null);
    }
  }, [enabled, refresh]);

  return { ...snapshot, busyId, refresh, act };
}

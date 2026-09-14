/**
 * The commit step of loading an inference session: probe it, check it against the
 * manifest contract, and only then hand it to the caller's registry — otherwise
 * free it.
 *
 * This used to live inline in `ensureModel()` in app/page.tsx, where two things
 * went wrong. `probeSessionShape()` reported failure by returning null, and
 * `validateSessionContract()` skips every shape rule when it has no probe, so a
 * session whose `run()` had thrown still produced zero violations as long as it
 * declared input and output names. The load then continued: the dead session was
 * written into `sessionsRef`, `modelHashRef` recorded a hash for it, and the
 * backend and loaded-model counters were updated. Nothing freed it until the
 * operator stopped the camera, and in the meantime the detection loop scored
 * every frame through a session that had already failed.
 *
 * The steps are collected here, behind injected dependencies, because the
 * original lives inside a React component and cannot be exercised directly.
 */

import type { ContractViolation } from './model-registry.ts';

export type SessionProbe = Readonly<{
  inputShape: readonly number[];
  outputDims: readonly number[];
}>;

export type CommitProbedSessionDeps = Readonly<{
  /** Run one frame through the session. May reject, and may still return null if
   * an older probe implementation reports failure that way. */
  probe: () => Promise<SessionProbe | null | undefined>;
  validate: (probe: SessionProbe) => readonly ContractViolation[];
  /** Free the session. Called at most once, and only when registration did not
   * happen. */
  release: () => unknown;
  /** Publish the session to the caller's refs/state. Runs only after the probe
   * answered and every contract rule passed. */
  register: (probe: SessionProbe) => void;
}>;

/** Thrown when a session was created but must not be used. The message always
 * names the model and says what went wrong, because it is shown to the operator
 * verbatim by the camera start screen. */
export class ModelSessionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ModelSessionError';
  }
}

/** Raised by a `register` callback that finds the load is no longer wanted —
 * the operator stopped the camera while an optional model was still downloading.
 *
 * It travels out of commitProbedSession() unchanged, and because registration did
 * not happen the session is released on the way. The caller tells it apart from a
 * real failure so a deliberate stop is not reported as "chưa tải được". */
export class ModelLoadCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelLoadCancelledError';
  }
}

export function describeViolations(violations: readonly ContractViolation[]): string {
  return violations
    .map((item) => `${item.field} mong đợi ${item.expected}, nhận ${item.actual}`)
    .join('; ');
}

/**
 * Probe → validate → register, or release and throw.
 *
 * `release` is called from a `finally`, so it runs exactly once no matter which
 * step failed, and never at all once the session has been registered — which
 * matters because `ensureModel()` hands one session to several manifest keys and
 * the stop path frees it once for all of them.
 */
export async function commitProbedSession(
  label: string,
  deps: CommitProbedSessionDeps,
): Promise<SessionProbe> {
  let registered = false;
  try {
    let probe: SessionProbe | null | undefined;
    try {
      probe = await deps.probe();
    } catch (error) {
      throw new ModelSessionError(
        `Model ${label} không dùng được: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!probe?.outputDims?.length) {
      throw new ModelSessionError(
        `Model ${label} không dùng được: bước chạy thử không trả về tensor output nào.`,
      );
    }

    const violations = deps.validate(probe);
    if (violations.length) {
      throw new ModelSessionError(
        `Model ${label} không đúng hợp đồng input/output: ${describeViolations(violations)}`,
      );
    }

    deps.register(probe);
    // Set after register() returns: a register that throws leaves the caller's
    // refs in an unknown state, and a session nothing tracks would never be
    // freed, so treat that as a failed load and release it too.
    registered = true;
    return probe;
  } finally {
    if (!registered) {
      try {
        await deps.release();
      } catch (error) {
        // Best-effort cleanup. The load failure is the error worth reporting;
        // replacing it with a release failure would hide the cause.
        console.warn('Không giải phóng được session inference sau khi tải model thất bại.', error);
      }
    }
  }
}

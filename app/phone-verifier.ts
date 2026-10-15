/**
 * Second look at every phone box the COCO detector reports.
 *
 * YOLO26s puts a "cell phone" box tightly on dark wallets and held cards: on the
 * project's OD-WeaponDetection VAL groups, at the production phone threshold
 * 0.45, 31/97 purse images and 5/16 card images carried a phone box whose median
 * IoU with the purse was 0.92 (runs/codex-phone-sohas-20261015). Raising the
 * phone threshold loses real phones faster than it removes those boxes.
 *
 * The verifier is a five-class crop classifier (bill, card, other, phone, purse;
 * YOLO11n-cls, 128 px) trained on project-TRAIN Sohas groups plus licence-checked
 * COCO train2017 phone-in-use crops (work/prepare_phone_verifier*.py). A box is
 * dropped only when the classifier is confident the crop is a purse, card or bill
 * — "other" and low-confidence crops keep the box, so an unfamiliar view of a real
 * phone is not thrown away. On those VAL groups this kept 37/46 phones (unchanged)
 * and cut purse 31/97 -> 7/97, card 5/16 -> 0/16, bill 4/147 -> 0/147
 * (runs/claude-phone-verifier-20261016/val-before-after-v2.json).
 */
import { pixelsToTensor, type Detection, type ManifestEntry, type OrtSession } from './vision-base.ts';

type OrtModule = typeof import('onnxruntime-web/webgpu');

/** Output order of the exported classifier; a contract with the weights. */
export const PHONE_VERIFIER_CLASSES = ['bill', 'card', 'other', 'phone', 'purse'] as const;
const CONFUSER_INDEXES = [0, 1, 4]; // bill, card, purse

/** Square side relative to the box's longer side, as in prepare_phone_verifier.crop(). */
export const PHONE_VERIFIER_MARGIN = 1.25;

/** At most this many boxes are re-checked per frame; the rest pass unchanged. */
export const PHONE_VERIFIER_MAX_BOXES = 4;

/** Python's round(): halves go to the even neighbour. Training crops were cut
 * with it, so a JS Math.round region would differ by a pixel on .5 edges. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** The region (frame pixels, may extend past the frame) the classifier looks at:
 * a square 1.25x the box's longer side, each edge rounded independently exactly as
 * prepare_phone_verifier.crop() did, so width and height can differ by a pixel. */
export function phoneVerifierRegion(box: Pick<Detection, 'x1' | 'y1' | 'x2' | 'y2'>) {
  const side = Math.max(Math.max(box.x2 - box.x1, box.y2 - box.y1) * PHONE_VERIFIER_MARGIN, 8);
  const cx = (box.x1 + box.x2) / 2;
  const cy = (box.y1 + box.y2) / 2;
  const x = roundHalfEven(cx - side / 2);
  const y = roundHalfEven(cy - side / 2);
  return { x, y, width: roundHalfEven(cx + side / 2) - x, height: roundHalfEven(cy + side / 2) - y };
}

/** True when the crop is confidently a purse, card or bill rather than a phone. */
export function verifierRejects(probabilities: ArrayLike<number>, threshold: number): boolean {
  if (probabilities.length !== PHONE_VERIFIER_CLASSES.length) return false;
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold >= 1) return false;
  let total = 0;
  for (let index = 0; index < probabilities.length; index += 1) {
    const value = Number(probabilities[index]);
    if (!Number.isFinite(value) || value < 0 || value > 1) return false;
    total += value;
  }
  // The weights export softmax probabilities. Logits or a corrupt answer must
  // preserve the phone, including when only the phone/other slot is invalid.
  if (Math.abs(total - 1) > 0.001) return false;
  let confuser = 0;
  for (const index of CONFUSER_INDEXES) {
    confuser += Number(probabilities[index]);
  }
  return confuser >= threshold;
}

type CropContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
let cropContext: CropContext | null = null;

function context(size: number): CropContext | null {
  if (cropContext && cropContext.canvas.width === size) return cropContext;
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(size, size)
    : Object.assign(document.createElement('canvas'), { width: size, height: size });
  cropContext = canvas.getContext('2d', { willReadFrequently: true }) as CropContext | null;
  return cropContext;
}

export type PhoneVerification = Readonly<{
  kept: Detection[];
  /** Boxes dropped as purse/card/bill, with the confuser probability that decided it. */
  rejected: Array<Readonly<{ phone: Detection; confuser: number }>>;
}>;

/** Per-run budget. The classifier costs ~2 ms natively on a 128 px crop; a run
 * this slow means the runtime is wedged, not that the frame is merely busy. */
export const PHONE_VERIFIER_RUN_TIMEOUT_MS = 1_000;

/** The camera run that owned this verification ended (stop, restart, source change). */
export class PhoneVerifierCancelledError extends Error {
  constructor() {
    super('Lượt kiểm tra điện thoại thuộc camera đã dừng.');
    this.name = 'PhoneVerifierCancelledError';
  }
}

/** A run did not settle in time. ONNX cannot be cancelled: `pending` is the run
 * still executing, and the session must not be released before it settles. */
export class PhoneVerifierTimeoutError extends Error {
  readonly pending: Promise<unknown>;
  constructor(pending: Promise<unknown>) {
    super('Bộ kiểm tra điện thoại không phản hồi kịp.');
    this.name = 'PhoneVerifierTimeoutError';
    this.pending = pending;
  }
}

export type PhoneVerifierGuard = Readonly<{
  /** Checked before every crop: false stops before another run is issued. */
  isCurrent: () => boolean;
  /** Told about every run before it is awaited, so the owner can keep the session
   * alive until that run settles even if the camera stops meanwhile. */
  onRun?: (run: Promise<unknown>) => void;
  timeoutMs?: number;
}>;

/** Re-check phone boxes. The caller must catch failures and keep the original
 * list; rejection never returns a partially filtered list. */
export async function verifyPhones(
  ort: OrtModule,
  session: OrtSession,
  spec: ManifestEntry,
  source: CanvasImageSource,
  phones: readonly Detection[],
  guard: PhoneVerifierGuard = { isCurrent: () => true },
): Promise<PhoneVerification> {
  if (!phones.length) return { kept: [], rejected: [] };
  const size = spec.inputSize;
  const ctx = context(size);
  if (!ctx) return { kept: [...phones], rejected: [] };
  const kept: Detection[] = [];
  const rejected: Array<{ phone: Detection; confuser: number }> = [];
  for (let index = 0; index < phones.length; index += 1) {
    const phone = phones[index];
    if (index >= PHONE_VERIFIER_MAX_BOXES) {
      kept.push(phone);
      continue;
    }
    if (!guard.isCurrent()) throw new PhoneVerifierCancelledError();
    const { x, y, width, height } = phoneVerifierRegion(phone);
    // Outside the frame stays black, matching PIL's crop padding used in training.
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(source, x, y, width, height, 0, 0, size, size);
    const input = pixelsToTensor(ctx.getImageData(0, 0, size, size).data, size);
    const run = session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, size, size]) });
    guard.onRun?.(run);
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let result: Awaited<typeof run>;
    try {
      result = await Promise.race([
        run,
        new Promise<never>((_resolve, reject) => {
          timer = globalThis.setTimeout(
            () => reject(new PhoneVerifierTimeoutError(run)),
            guard.timeoutMs ?? PHONE_VERIFIER_RUN_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) globalThis.clearTimeout(timer);
    }
    const probabilities = result[session.outputNames[0]].data as Float32Array;
    if (verifierRejects(probabilities, spec.threshold)) {
      rejected.push({ phone, confuser: probabilities[0] + probabilities[1] + probabilities[4] });
    } else {
      kept.push(phone);
    }
  }
  return { kept, rejected };
}

/** The one owner of every phone-verifier session's teardown.
 *
 * Stop, restart, a timed-out run, quarantine and unmount all used to schedule
 * their own release, so the same session could be released twice, released
 * under a run still executing, or registered after quarantine by a load that was
 * already in flight. Here a session is released exactly once, and only when no
 * run issued on it is still pending; quarantine retires every adopted session and
 * refuses any later one, so the verifier is off consistently for the document. */
export type PhoneVerifierLifecycle = Readonly<{
  isQuarantined: () => boolean;
  /** Call at publish time. False: do not register it (the loader still owns and frees it). */
  adopt: (session: OrtSession) => boolean;
  /** Adopted, not retired, not quarantined. */
  usable: (session: OrtSession) => boolean;
  /** Record a run issued on an adopted session; release waits for it. */
  track: (session: OrtSession, run: Promise<unknown>) => void;
  /** Stop using it; released now, or when its last pending run settles. Idempotent. */
  retire: (session: OrtSession) => void;
  /** Turn the verifier off for this document and retire every adopted session. */
  quarantine: () => void;
}>;

export function createPhoneVerifierLifecycle(release: (session: OrtSession) => unknown): PhoneVerifierLifecycle {
  type Slot = { pending: Set<Promise<unknown>>; retired: boolean; released: boolean };
  const slots = new Map<OrtSession, Slot>();
  let quarantined = false;

  function releaseOnce(session: OrtSession, slot: Slot) {
    if (slot.released) return;
    slot.released = true;
    slots.delete(session);
    try {
      void Promise.resolve(release(session)).catch(() => undefined);
    } catch {
      // A failing release must not break the caller's teardown path.
    }
  }

  function retire(session: OrtSession) {
    const slot = slots.get(session);
    if (!slot || slot.released) return;
    slot.retired = true;
    if (slot.pending.size === 0) releaseOnce(session, slot);
  }

  return {
    isQuarantined: () => quarantined,
    adopt(session) {
      if (quarantined) return false;
      if (!slots.has(session)) slots.set(session, { pending: new Set(), retired: false, released: false });
      return true;
    },
    usable(session) {
      const slot = slots.get(session);
      return !quarantined && Boolean(slot) && !slot!.retired && !slot!.released;
    },
    track(session, run) {
      const slot = slots.get(session);
      if (!slot || slot.released) return;
      slot.pending.add(run);
      const settle = () => {
        slot.pending.delete(run);
        if (slot.retired && slot.pending.size === 0) releaseOnce(session, slot);
      };
      run.then(settle, settle);
    },
    retire,
    quarantine() {
      quarantined = true;
      for (const session of [...slots.keys()]) retire(session);
    },
  };
}

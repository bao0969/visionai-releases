export type BehaviorCapability = Readonly<{
  available: boolean;
  model: 'knife' | null;
  reason: string;
}>;

/**
 * Runtime capability contract for behaviors that previously shared the
 * missing `weapon/model.onnx` path. These are deliberately explicit and
 * fail-closed: no detector call, confidence, alert, or event may be inferred
 * from a model asset that is absent from the production bundle.
 *
 * Historical alert/event labels remain untouched; this only describes what
 * the current runtime can produce.
 */
export const BEHAVIOR_CAPABILITIES = Object.freeze({
  punching: Object.freeze({
    available: false,
    model: null,
    reason: 'Không khả dụng: temporal_lr_v2 chưa có MediaPipe pose runtime và chưa được xác thực trên CCTV production.',
  }),
  fighting: Object.freeze({
    available: false,
    model: null,
    reason: 'Không khả dụng: chưa có model production hợp lệ cho hành vi bạo lực.',
  }),
  holding_weapon: Object.freeze({
    available: false,
    model: null,
    reason: 'Không khả dụng: chưa có model production hợp lệ cho hành vi cầm vũ khí.',
  }),
  slapping: Object.freeze({
    available: false,
    model: null,
    reason: 'Không khả dụng: chưa có model production hợp lệ cho hành vi tát.',
  }),
  knife: Object.freeze({
    available: true,
    model: 'knife',
    reason: 'Standalone knife detector đã deploy; person-holding-knife vẫn là AI detection cộng rule hình học.',
  }),
} satisfies Record<string, BehaviorCapability>);

/** Production weapon-model classes allowed to emit alerts/events. Empty by
 * architectural decision: the nine-class model is not deployed and must not
 * be fetched or treated as a working detector. */
export function activeWeaponClassIds(): readonly number[] {
  return [];
}

export function unavailableBehaviorSummary(): string {
  return 'Không khả dụng: đấm, bạo lực, cầm vũ khí và tát (chưa có model production hợp lệ).';
}

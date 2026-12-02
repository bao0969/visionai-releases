/** Body re-identification model (OSNet-AIN x1.0, MSMT17), fetched only while
 * someone is enrolled. Pinned byte-for-byte; see public/models/reid/ATTRIBUTION.md
 * and reports/person-reid-20261130.md. */
export const REID_MODEL = {
  key: 'reid.osnet-ain',
  url: '/models/reid/osnet_ain_x1_0_msmt17.onnx',
  bytes: 8_742_442,
  sha256: 'f11a8fa82c3980f13f563210ddf197346bbd8d1bd0dca364c4ad6c4e39794116',
} as const;

export const REID_ASSETS = [REID_MODEL] as const;

/** Face detector and recogniser for known-person recognition, fetched only when
 * that feature is on. Pinned byte-for-byte; see public/models/face/ATTRIBUTION.md
 * and reports/face-identity-20261125.md. */
export const FACE_DETECTOR_MODEL = {
  url: '/models/face/yunet-2023mar.onnx',
  bytes: 232_589,
  sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
} as const;

export const FACE_EMBEDDING_MODEL = {
  url: '/models/face/sface-2021dec.onnx',
  bytes: 38_696_353,
  sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
} as const;

export const FACE_ASSETS = [
  { key: 'face.detector', ...FACE_DETECTOR_MODEL },
  { key: 'face.embedding', ...FACE_EMBEDDING_MODEL },
] as const;

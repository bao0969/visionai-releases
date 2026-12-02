/** Face detector and recogniser for known-person recognition, fetched only when
 * that feature is on. Pinned byte-for-byte; see public/models/face/ATTRIBUTION.md,
 * reports/face-identity-20261125.md and reports/person-reid-20261130.md. */
export const FACE_DETECTOR_MODEL = {
  url: '/models/face/yunet-2023mar.onnx',
  bytes: 232_589,
  sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
} as const;

const part = (n: number, bytes: number, sha256: string) => ({
  path: `adaface-ir101.part${n}.bin`, url: `/models/face/adaface/adaface-ir101.part${n}.bin`, bytes, sha256,
}) as const;

/** AdaFace IR-101 trained on WebFace12M (CVLFace, MIT code; the training set is
 * for non-commercial research). 512-d embedding whose norm measures face
 * quality. Weights stored as float16 in seven parts, computed in float32. */
export const FACE_EMBEDDING_MODEL = {
  modelId: 'adaface-ir101-webface12m',
  dimensions: 512,
  url: '/models/face/adaface/adaface-ir101.onnx',
  bytes: 178_163,
  sha256: 'f2bb7db2c2e4ee131016645abeb4daa82965ef5965a9467ae429fb74d35e95f0',
  externalData: [
    part(0, 8_192, '904c50d569df66620e703ffc1a6f0e1a77525c4bd7d77db8db29db16174d247d'),
    part(1, 25_690_112, 'afe9ecf1bb265387c71569e15e05df9688ed181e886a672987ebb4038e1ab219'),
    part(2, 24_134_016, '6380f00a999826be5849c5daae81cf720b1e0ad10d64e5056ce83b02ef395aca'),
    part(3, 24_794_112, 'fc7094b358cba1a857836d2a3a1e7a0da1037baeaa9a5f646c538618878e04ca'),
    part(4, 24_794_112, 'bfc675bcb6ad60076d7518243f7e8d23fb4b36cc81dfc05af293ce8b7bc33484'),
    part(5, 21_510_144, '0d58445a8527f3685d3a0fa2f087b97524fa7c6e943f60a51aee7fe249139344'),
    part(6, 9_478_144, '696855b4152c7bcd11fe38d0316ce05bd9eff9e6ed41b4d16bc80e927c962a5f'),
  ],
} as const;

/** The SFace model used until 2026-12-02. No longer loaded by the face worker;
 * kept for the parity fixture (tests/fixtures/face-parity.json). */
export const SFACE_LEGACY_MODEL = {
  url: '/models/face/sface-2021dec.onnx',
  bytes: 38_696_353,
  sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
} as const;

export const FACE_ASSETS = [
  { key: 'face.detector', ...FACE_DETECTOR_MODEL },
  { key: 'face.embedding.adaface', url: FACE_EMBEDDING_MODEL.url, bytes: FACE_EMBEDDING_MODEL.bytes, sha256: FACE_EMBEDDING_MODEL.sha256 },
  ...FACE_EMBEDDING_MODEL.externalData.map((file, n) => ({ key: `face.embedding.adaface.part${n}`, url: file.url, bytes: file.bytes, sha256: file.sha256 })),
  { key: 'face.embedding.sface-legacy', ...SFACE_LEGACY_MODEL },
] as const;

// Browser-only models kept outside the alert-detector manifest.
export const FACE_MODELS = {
  detector: {
    key: 'desktop.face.detector',
    url: '/models/face/yunet.onnx',
    bytes: 232_589,
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  },
  recognizer: {
    key: 'desktop.face.recognizer',
    url: '/models/face/sface-int8.onnx',
    bytes: 9_896_933,
    sha256: '2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a',
  },
} as const;

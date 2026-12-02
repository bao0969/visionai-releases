"""Reference AdaFace embeddings for the synthetic faces of tests/fixtures/face-parity.json:
OpenCV alignCrop (the 112 template) + the original float32 AdaFace export.
Usage: python adaface_fixture.py <repo> <adaface fp32 onnx> <out json>"""
import base64
import json
import sys
import zlib

import cv2
import numpy as np
import onnxruntime as ort

repo, model, out = sys.argv[1:4]
fixture = json.load(open(f"{repo}/tests/fixtures/face-parity.json"))
rec = cv2.FaceRecognizerSF.create(f"{repo}/public/models/face/sface-2021dec.onnx", "")
sess = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
faces = []
for i, face in enumerate(fixture["faces"]):
    rgba = np.frombuffer(zlib.decompress(base64.b64decode(face["rgba_zlib_b64"])), np.uint8).reshape(face["height"], face["width"], 4)
    bgr = np.ascontiguousarray(rgba[:, :, [2, 1, 0]])
    lm = np.array(face["landmarks"], np.float32).reshape(-1)
    info = np.concatenate([[0, 0, face["width"], face["height"]], lm, [1]]).astype(np.float32)[None]
    crop = rec.alignCrop(bgr, info)
    x = (crop[:, :, ::-1].astype(np.float32) / 255 - 0.5) / 0.5
    e = sess.run(None, {"faces": x.transpose(2, 0, 1)[None].copy()})[0][0]
    faces.append({"index": i, "adaface_embedding": [round(float(v), 6) for v in e / np.linalg.norm(e)], "norm": round(float(np.linalg.norm(e)), 4)})
json.dump({"source": "tests/fixtures/face-parity.json faces, OpenCV alignCrop, AdaFace IR-101 fp32 (minchul/cvlface_adaface_ir101_webface12m)", "faces": faces}, open(out, "w"))
print(len(faces), [f["norm"] for f in faces])

"""Export AdaFace IR-101 (WebFace12M, minchul/cvlface_adaface_ir101_webface12m) to ONNX.

Input  `faces` (N, 3, 112, 112) float32, RGB, (x/255 - 0.5) / 0.5, ArcFace 5-point aligned.
Output `embeddings` (N, 512) float32, not normalised (its norm is AdaFace's quality signal).
Weights come from model.safetensors (no pickle). Checks ONNX Runtime vs PyTorch.
Usage: python export_adaface.py <model.safetensors> <out.onnx>
"""
import sys

import numpy as np
import onnxruntime as ort
import torch
from safetensors.torch import load_file

sys.path.insert(0, __import__("os").path.dirname(__file__))
from adaface_backbone import IR_101  # noqa: E402

weights, out = sys.argv[1], sys.argv[2]
state = {k[len("model.net."):]: v for k, v in load_file(weights).items() if k.startswith("model.net.")}
net = IR_101(input_size=(112, 112))
missing, unexpected = net.load_state_dict(state, strict=True), None
net.eval()

x = torch.randn(4, 3, 112, 112).clamp(-1, 1)
with torch.no_grad():
    ref = net(x).numpy()
torch.onnx.export(net, x, out, input_names=["faces"], output_names=["embeddings"],
                  dynamic_axes={"faces": {0: "batch"}, "embeddings": {0: "batch"}}, opset_version=17, dynamo=False)
sess = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
got = sess.run(None, {"faces": x.numpy()})[0]
cos = (got * ref).sum(1) / np.linalg.norm(got, axis=1) / np.linalg.norm(ref, axis=1)
print("max abs diff", float(np.abs(got - ref).max()), "min cosine", float(cos.min()))

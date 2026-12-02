"""Pack the AdaFace ONNX for the browser/desktop app:
- weights stored as float16 (half the bytes), each followed by a Cast to float32,
  so the graph still computes in float32 (ONNX Runtime folds the casts at load);
- weights moved to external data files of at most PART_BYTES each (GitHub
  refuses files over 100 MB; the repo keeps hosted assets small).
Prints the parts with sizes and SHA-256 and checks the packed model against the
original on random inputs.
Usage: python pack_adaface.py <in.onnx> <out dir> <name>
"""
import hashlib
import os
import sys

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper, numpy_helper

src, out_dir, name = sys.argv[1:4]
PART_BYTES = 24 * 1024 * 1024
os.makedirs(out_dir, exist_ok=True)
model = onnx.load(src)
graph = model.graph
new_inits, casts = [], []
for init in graph.initializer:
    arr = numpy_helper.to_array(init)
    if arr.dtype == np.float32 and arr.size >= 1024:
        half = numpy_helper.from_array(arr.astype(np.float16), init.name + "__fp16")
        new_inits.append(half)
        casts.append(helper.make_node("Cast", [half.name], [init.name], to=onnx.TensorProto.FLOAT, name=init.name + "__cast"))
    else:
        new_inits.append(init)
del graph.initializer[:]
graph.initializer.extend(new_inits)
nodes = list(graph.node)
del graph.node[:]
graph.node.extend(casts + nodes)

# Assign each large initializer to a part file, filling parts up to PART_BYTES.
part, used, offsets = 0, 0, {}
for init in graph.initializer:
    raw = numpy_helper.to_array(init).tobytes()
    if len(raw) < 1024:
        continue
    if used and used + len(raw) > PART_BYTES:
        part, used = part + 1, 0
    location = f"{name}.part{part}.bin"
    offsets.setdefault(location, bytearray()).extend(raw)
    init.ClearField("raw_data")
    del init.float_data[:]
    del init.int32_data[:]
    init.data_location = onnx.TensorProto.EXTERNAL
    del init.external_data[:]
    for k, v in (("location", location), ("offset", str(used)), ("length", str(len(raw)))):
        entry = init.external_data.add()
        entry.key, entry.value = k, v
    used += len(raw)
graph_path = os.path.join(out_dir, f"{name}.onnx")
with open(graph_path, "wb") as f:
    f.write(model.SerializeToString())
for location, data in offsets.items():
    with open(os.path.join(out_dir, location), "wb") as f:
        f.write(data)

for file in [f"{name}.onnx"] + sorted(offsets, key=lambda s: int(s.split("part")[1].split(".")[0])):
    data = open(os.path.join(out_dir, file), "rb").read()
    print(file, len(data), hashlib.sha256(data).hexdigest())

x = np.random.default_rng(1).uniform(-1, 1, (8, 3, 112, 112)).astype(np.float32)
a = ort.InferenceSession(src, providers=["CPUExecutionProvider"]).run(None, {"faces": x})[0]
b = ort.InferenceSession(graph_path, providers=["CPUExecutionProvider"]).run(None, {"faces": x})[0]
cos = (a * b).sum(1) / np.linalg.norm(a, axis=1) / np.linalg.norm(b, axis=1)
print("fp16-storage vs fp32: min cosine", float(cos.min()), "norm ratio", float((np.linalg.norm(b, axis=1) / np.linalg.norm(a, axis=1)).mean()))

# Face models for known-person recognition (2026-11-25)

Both files are byte-for-byte the OpenCV Zoo releases (github.com/opencv/opencv_zoo),
pinned by SHA-256 in `app/face-assets.ts` and checked by `pnpm models:verify`.

| File | Model | Licence | SHA-256 |
|---|---|---|---|
| `yunet-2023mar.onnx` | YuNet face detector, 640x640, 5 landmarks (Shiqi Yu et al.) | MIT, `LICENSE-yunet-MIT.txt` | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `sface-2021dec.onnx` | SFace MobileFaceNet, 128-d embedding (Yaoyao Zhong; ONNX by Chengrui Wang) | Apache-2.0, `LICENSE-sface-Apache-2.0.txt` | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |

Measured here (not a camera result): OpenCV's own YuNet + SFace pipeline on the
6,000 LFW pairs, 10-fold, 99.42% verification accuracy; at cosine 0.363, 0.07% of
different-person pairs accepted and 1.5% of same-person pairs rejected. LFW is
news photographs, mostly frontal; CCTV faces are smaller, blurrier and turned.
See `reports/face-identity-20261125.md`.

SFace's upstream training data was a public face-recognition set (per the SFace
paper); the trained weights are released under Apache-2.0. Enrolled faces in
VisionAI are biometric personal data: only embeddings are stored, with the
operator's recorded consent, and they can be deleted from the dashboard.

## Earlier Desktop face models

# Face models

- YuNet uses the fixed-size `face_detection_yunet_2023mar.onnx` weights under the MIT license. [Source](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet)
- SFace uses the `face_recognition_sface_2021dec_int8.onnx` weights under the Apache 2.0 license. [Source](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface)

The weights are redistributed without modification. See [YuNet license](LICENSE-YuNet.txt) and [SFace license](LICENSE-SFace.txt).

## AdaFace IR-101 (since 2026-12-02)

`adaface/adaface-ir101.onnx` + `adaface-ir101.part0-6.bin`: AdaFace IR-101 trained on
WebFace12M (Minchul Kim et al., "AdaFace: Quality Adaptive Margin for Face
Recognition", CVPR 2022), from `minchul/cvlface_adaface_ir101_webface12m`
(CVLFace, MIT licence, `LICENSE-adaface-MIT.txt`). The training set WebFace12M
is licensed for non-commercial research; the owner accepted this for VisionAI
on 2026-12-02. Exported from `model.safetensors` (SHA-256
`2ea535a43877bd3de8091903935c783ce335be66a9f8917fae9a7a18ae4bbf56`) and packed
with float16 weights in parts, computed in float32
(`reports/recognition-upgrade-20261202/scripts/`). SHA-256 of each file is
pinned in `app/face-assets.ts`. SFace (`sface-2021dec.onnx`) is kept only for
the parity fixture.

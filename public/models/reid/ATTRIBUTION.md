# Body re-identification model (2026-11-30)

| File | Model | Licence | SHA-256 |
|---|---|---|---|
| `osnet_ain_x1_0_msmt17.onnx` | OSNet-AIN x1.0 trained on MSMT17 (Kaiyang Zhou et al., TPAMI 2021). 256x128 RGB crop in, 512-d embedding out. | MIT, `LICENSE-torchreid-MIT.txt` | `f11a8fa82c3980f13f563210ddf197346bbd8d1bd0dca364c4ad6c4e39794116` |

Byte-for-byte the ONNX export published at
https://huggingface.co/mprib/osnet-ain-x1-0-msmt17-onnx (MIT). That export is the
upstream Torchreid weights
`osnet_ain_x1_0_msmt17_256x128_amsgrad_ep50_lr0.0015_coslr_b64_fb10_softmax_labsmth_flip_jitter.pth`
(SHA-256 `8a07e8da38946f7cee37f4561617bf8b6d2fe8f3a4027852893ea092e46d919f`,
https://huggingface.co/kaiyangzhou/osnet) in evaluation mode, opset 17, dynamic
batch. Pinned in `app/reid-assets.ts` and checked by `pnpm models:verify`.

Input contract: `crops` (N, 3, 256, 128) float32, RGB scaled to [0, 1], then
ImageNet mean (0.485, 0.456, 0.406) / std (0.229, 0.224, 0.225). Output
`embeddings` (N, 512), not unit length (VisionAI L2-normalises them).

The embedding mostly describes clothing and build, so it is only trusted for the
same day (`lib/ai/person-identity.ts`). Measured thresholds: see
`reports/person-reid-20261130.md`.

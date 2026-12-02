import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import test from 'node:test';
import * as ort from 'onnxruntime-web';
import {
  SFACE_INPUT, YUNET_INPUT, adafaceTensor, alignedFaceTensor, alignmentMatrix, cosine, decodeYunet, embeddingWithQuality,
  normalizeEmbedding, usableFace, yunetTensor,
} from './face-pipeline.ts';
import { FACE_EMBEDDING_MODEL } from '../../app/face-assets.ts';

const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/face-parity.json', import.meta.url), 'utf8')) as {
  faces: Array<{ width: number; height: number; rgba_zlib_b64: string; landmarks: [number, number][]; opencv_embedding: number[] }>;
};

test('alignment maps the template onto itself and a scaled, shifted face back onto the template', () => {
  const template: [number, number][] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
  const identity = alignmentMatrix(template);
  [1, 0, 0, 0, 1, 0].forEach((v, i) => assert.ok(Math.abs(identity[i] - v) < 1e-9, `identity[${i}]`));
  const moved = template.map(([x, y]) => [2 * x + 30, 2 * y + 10] as [number, number]);
  const [a, b, tx, c, d, ty] = alignmentMatrix(moved);
  for (let i = 0; i < 5; i++) {
    const [x, y] = moved[i];
    assert.ok(Math.abs(a * x + b * y + tx - template[i][0]) < 1e-6);
    assert.ok(Math.abs(c * x + d * y + ty - template[i][1]) < 1e-6);
  }
});

test('the aligned SFace input reproduces OpenCV FaceRecognizerSF embeddings', async () => {
  ort.env.wasm.numThreads = 1;
  const bytes = readFileSync(new URL('../../public/models/face/sface-2021dec.onnx', import.meta.url));
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  for (const face of fixture.faces) {
    const data = new Uint8Array(inflateSync(Buffer.from(face.rgba_zlib_b64, 'base64')));
    const input = alignedFaceTensor({ data, width: face.width, height: face.height }, face.landmarks);
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SFACE_INPUT, SFACE_INPUT]) });
    const ours = normalizeEmbedding(out[session.outputNames[0]].data as Float32Array);
    // OpenCV's warpAffine interpolates in fixed point; the embeddings still agree closely.
    assert.ok(cosine(ours, face.opencv_embedding) > 0.995, `cosine ${cosine(ours, face.opencv_embedding)}`);
  }
  await session.release();
});

test('YuNet decoding follows the anchor layout, maps back through the letterbox scale and suppresses duplicates', () => {
  const outputs: Record<string, { data: Float32Array }> = {};
  for (const stride of [8, 16, 32]) {
    const n = (YUNET_INPUT / stride) ** 2;
    outputs[`cls_${stride}`] = { data: new Float32Array(n) };
    outputs[`obj_${stride}`] = { data: new Float32Array(n) };
    outputs[`bbox_${stride}`] = { data: new Float32Array(4 * n) };
    outputs[`kps_${stride}`] = { data: new Float32Array(10 * n) };
  }
  // One face at stride 16, cell (row 10, col 20): centre (20.5*16, 10.5*16) = (328, 168), size 64x80.
  const put = (stride: number, row: number, col: number, score: number) => {
    const i = row * (YUNET_INPUT / stride) + col;
    outputs[`cls_${stride}`].data[i] = score; outputs[`obj_${stride}`].data[i] = score;
    outputs[`bbox_${stride}`].data.set([0.5, 0.5, Math.log(4), Math.log(5)], 4 * i);
    outputs[`kps_${stride}`].data.set([0, 0, 1, 0, 0.5, 0.5, 0, 1, 1, 1], 10 * i);
  };
  put(16, 10, 20, 0.9);
  put(16, 10, 21, 0.8); // neighbouring anchor on the same face: suppressed
  const faces = decodeYunet(outputs, 2);
  assert.equal(faces.length, 1);
  const [face] = faces;
  assert.ok(Math.abs(face.score - 0.9) < 1e-6);
  assert.deepEqual([face.x, face.y, face.width, face.height].map((v) => Math.round(v * 100) / 100), [148, 64, 32, 40]);
  assert.deepEqual(face.landmarks[1], [168, 80]);
});

test('detector input is BGR planes of the 640x640 letterboxed frame', () => {
  const data = new Uint8ClampedArray(YUNET_INPUT * YUNET_INPUT * 4);
  data.set([10, 20, 30, 255], 0);
  const tensor = yunetTensor({ data, width: YUNET_INPUT, height: YUNET_INPUT });
  const plane = YUNET_INPUT * YUNET_INPUT;
  assert.deepEqual([tensor[0], tensor[plane], tensor[2 * plane]], [30, 20, 10]);
  assert.throws(() => yunetTensor({ data, width: 320, height: 320 }));
});

test('tiny and turned faces are not used for identity', () => {
  const frontal = { x: 0, y: 0, width: 80, height: 90, score: 0.9,
    landmarks: [[25, 35], [55, 35], [40, 50], [28, 70], [52, 70]] as [number, number][] };
  assert.equal(usableFace(frontal), true);
  assert.equal(usableFace({ ...frontal, width: 30, height: 32 }), false);
  assert.equal(usableFace({ ...frontal, landmarks: [[25, 35], [55, 35], [72, 50], [28, 70], [52, 70]] }), false);
  assert.throws(() => normalizeEmbedding(new Float32Array(128)));
});

test('the shipped AdaFace model (float16 weights in seven parts) reproduces the float32 reference through the app alignment', async () => {
  const reference = JSON.parse(readFileSync(new URL('../../tests/fixtures/adaface-parity.json', import.meta.url), 'utf8')) as {
    faces: Array<{ index: number; adaface_embedding: number[]; norm: number }>;
  };
  ort.env.wasm.numThreads = 1;
  const asset = (url: string) => readFileSync(new URL(`../../public${url}`, import.meta.url));
  const session = await ort.InferenceSession.create(asset(FACE_EMBEDDING_MODEL.url), {
    executionProviders: ['wasm'],
    externalData: FACE_EMBEDDING_MODEL.externalData.map((file) => ({ path: file.path, data: new Uint8Array(asset(file.url)) })),
  });
  for (const expected of reference.faces) {
    const face = fixture.faces[expected.index];
    const data = new Uint8Array(inflateSync(Buffer.from(face.rgba_zlib_b64, 'base64')));
    const input = adafaceTensor({ data, width: face.width, height: face.height }, face.landmarks);
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, 112, 112]) });
    const { embedding, quality } = embeddingWithQuality(out[session.outputNames[0]].data as Float32Array);
    assert.ok(cosine(embedding, expected.adaface_embedding) > 0.995, `cosine ${cosine(embedding, expected.adaface_embedding)}`);
    assert.ok(Math.abs(quality - expected.norm) / expected.norm < 0.02, `norm ${quality} vs ${expected.norm}`);
  }
  await session.release();
});

export type ModelKey = 'phone' | 'posture' | 'phoneFallback' | 'weapon';

export type Detection = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  classId: number;
  label: string;
  group: ModelKey;
};

export type ManifestEntry = {
  url: string;
  externalData: Array<{ path: string; url: string }>;
  classes: string[];
  threshold: number;
  inputSize: number;
};

export type ModelManifest = Record<ModelKey, ManifestEntry>;

// Bump this value whenever any exported ONNX file changes. Model responses are
// cached aggressively because they are large; the versioned query prevents an
// older browser cache from silently continuing to run obsolete weights.
export const MODEL_ASSET_VERSION = '2026-08-25-r5';

type OrtModule = typeof import('onnxruntime-web/webgpu');
export type OrtSession = import('onnxruntime-web/webgpu').InferenceSession;

export const WEAPON_THRESHOLDS: Record<number, number> = {
  0: 0.80,
  1: 0.82,
  2: 0.70,
  3: 0.60,
  5: 0.78,
  6: 0.65,
  7: 0.65,
  8: 0.80,
};

export async function loadOrt() {
  // The WebGPU entry uses ONNX Runtime's Asyncify build. It supports the same
  // WebGPU + WASM fallback used below while keeping each hosted asset below
  // Sites' 25 MiB per-file limit (the default JSEP binary is slightly larger).
  const ort = await import('onnxruntime-web/webgpu');
  ort.env.logLevel = 'warning';
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 2)
    : 1;
  return ort;
}

export async function loadManifest(): Promise<ModelManifest> {
  const response = await fetch('/models/manifest.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('Không tải được danh sách model.');
  const manifest = await response.json() as ModelManifest;
  // The original custom phone/posture exports are no longer available. Use one
  // verified COCO detector for both required sessions so the demo can still
  // detect people and cell phones without depending on a specific camera.
  const sharedCocoModel = '/models/coco/model.onnx';
  const cocoClasses = manifest.phoneFallback.classes;
  manifest.phone = { ...manifest.phone, url: sharedCocoModel, externalData: [], classes: cocoClasses, threshold: 0.22 };
  manifest.posture = { ...manifest.posture, url: sharedCocoModel, externalData: [], classes: cocoClasses, threshold: 0.30 };
  const versionedUrl = (url: string) => `${url}${url.includes('?') ? '&' : '?'}v=${MODEL_ASSET_VERSION}`;
  return Object.fromEntries(
    Object.entries(manifest).map(([key, spec]) => [key, {
      ...spec,
      url: versionedUrl(spec.url),
      externalData: spec.externalData.map((file) => ({ ...file, url: versionedUrl(file.url) })),
    }]),
  ) as ModelManifest;
}

export async function createModelSession(
  ort: OrtModule,
  spec: ManifestEntry,
  preferWebGpu: boolean,
): Promise<{ session: OrtSession; backend: 'WebGPU' | 'CPU' }> {
  const baseOptions = {
    graphOptimizationLevel: 'all' as const,
    externalData: spec.externalData.map((file) => ({ path: file.path, data: file.url })),
  };

  if (preferWebGpu) {
    try {
      const session = await ort.InferenceSession.create(spec.url, {
        ...baseOptions,
        executionProviders: ['webgpu'],
      });
      return { session, backend: 'WebGPU' };
    } catch (error) {
      console.warn('WebGPU không dùng được cho model này, chuyển sang CPU.', error);
    }
  }

  const session = await ort.InferenceSession.create(spec.url, {
    ...baseOptions,
    executionProviders: ['wasm'],
  });
  return { session, backend: 'CPU' };
}

export function intersectionOverUnion(a: Detection, b: Detection) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
}

/** Remove duplicate posture boxes for the same person, regardless of class.
 * Sitting and standing are mutually exclusive, so class-wise NMS can otherwise
 * count one person twice and associate a phone with the wrong box.
 */
export function deduplicatePeople(detections: Detection[], threshold = 0.55) {
  const kept: Detection[] = [];
  for (const candidate of [...detections].sort((a, b) => b.score - a.score)) {
    if (kept.some((item) => intersectionOverUnion(item, candidate) > threshold)) continue;
    kept.push(candidate);
  }
  return kept;
}

/** Convert COCO person boxes into the two posture states used by the demo.
 * This is a coarse visual heuristic, not a trained posture classifier. */
export function inferCoarsePosture(detections: Detection[], standingRatio = 1.55) {
  return detections.map((item) => {
    const width = Math.max(1, item.x2 - item.x1);
    const height = Math.max(1, item.y2 - item.y1);
    const standing = height / width >= standingRatio;
    return {
      ...item,
      classId: standing ? 1 : 0,
      label: standing ? 'Đứng' : 'Ngồi',
    };
  });
}

/** Require the same spatial object to appear in two real inference scans. */
function spatialEvidenceClass(classId: number) {
  if (classId === 1 || classId === 2) return 'firearm';
  if (classId === 5 || classId === 6 || classId === 7) return 'violence-action';
  return String(classId);
}

/** Stable key for temporal confirmation even when equivalent model labels flicker. */
export function dangerEvidenceKey(detections: Detection[]) {
  return [...new Set(detections.map((item) => spatialEvidenceClass(item.classId)))]
    .sort()
    .join('|');
}

export function confirmSpatialDetections(
  previous: Detection[],
  current: Detection[],
  minimumIou = 0.30,
) {
  return current.filter((candidate) => previous.some(
    (item) => spatialEvidenceClass(item.classId) === spatialEvidenceClass(candidate.classId)
      && intersectionOverUnion(item, candidate) >= minimumIou,
  ));
}

/** Prevent a newly appeared object from inheriting the timer of an old object
 * that happened to have the same class. Equivalent labels may still match. */
export function sameDangerEvidence(
  previous: Detection[],
  current: Detection[],
  minimumIou = 0.15,
) {
  if (!previous.length || !current.length) return false;
  const unused = new Set(previous.map((_item, index) => index));
  for (const candidate of current) {
    let bestIndex = -1;
    let bestIou = minimumIou;
    for (const index of unused) {
      const item = previous[index];
      if (spatialEvidenceClass(item.classId) !== spatialEvidenceClass(candidate.classId)) continue;
      const iou = intersectionOverUnion(item, candidate);
      if (iou >= bestIou) {
        bestIou = iou;
        bestIndex = index;
      }
    }
    if (bestIndex < 0) return false;
    unused.delete(bestIndex);
  }
  return true;
}

/** Never reuse detections beyond their evidence window or across clock anomalies. */
export function freshSpatialDetections(
  detections: Detection[],
  observedAt: number,
  now: number,
  maximumAgeMs: number,
) {
  if (!observedAt || now < observedAt || now - observedAt > maximumAgeMs) return [];
  return detections;
}

export function overlapRatio(a: Detection, b: Detection) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const smaller = Math.min(areaA, areaB);
  return smaller > 0 ? intersection / smaller : 0;
}

function nonMaxSuppression(candidates: Detection[], threshold = 0.45, maxDetections = 40) {
  const kept: Detection[] = [];
  const sorted = candidates.sort((a, b) => b.score - a.score).slice(0, 240);
  for (const candidate of sorted) {
    if (kept.length >= maxDetections) break;
    if (kept.some((item) => item.classId === candidate.classId && intersectionOverUnion(item, candidate) > threshold)) {
      continue;
    }
    kept.push(candidate);
  }
  return kept;
}

export async function runModel(
  ort: OrtModule,
  session: OrtSession,
  spec: ManifestEntry,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  group: ModelKey,
  allowedClassIds?: Set<number>,
) {
  const size = spec.inputSize;
  const inputCanvas = document.createElement('canvas');
  inputCanvas.width = size;
  inputCanvas.height = size;
  const context = inputCanvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [];

  const scale = Math.min(size / sourceWidth, size / sourceHeight);
  const drawWidth = Math.round(sourceWidth * scale);
  const drawHeight = Math.round(sourceHeight * scale);
  const padX = Math.floor((size - drawWidth) / 2);
  const padY = Math.floor((size - drawHeight) / 2);
  context.fillStyle = '#727272';
  context.fillRect(0, 0, size, size);
  context.drawImage(source, 0, 0, sourceWidth, sourceHeight, padX, padY, drawWidth, drawHeight);

  const pixels = context.getImageData(0, 0, size, size).data;
  const area = size * size;
  const input = new Float32Array(area * 3);
  for (let index = 0; index < area; index += 1) {
    input[index] = pixels[index * 4] / 255;
    input[area + index] = pixels[index * 4 + 1] / 255;
    input[area * 2 + index] = pixels[index * 4 + 2] / 255;
  }

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const result = await session.run({ [inputName]: new ort.Tensor('float32', input, [1, 3, size, size]) });
  const tensor = result[outputName];
  const data = tensor.data as Float32Array;
  const dims = tensor.dims.map(Number);
  if (dims.length !== 3) return [];

  const channelFirst = dims[1] === spec.classes.length + 4;
  const attributes = channelFirst ? dims[1] : dims[2];
  const points = channelFirst ? dims[2] : dims[1];
  if (attributes < spec.classes.length + 4) return [];

  const at = (attribute: number, point: number) =>
    channelFirst ? Number(data[attribute * points + point]) : Number(data[point * attributes + attribute]);
  const candidates: Detection[] = [];

  for (let point = 0; point < points; point += 1) {
    let classId = -1;
    let score = 0;
    for (let candidateClass = 0; candidateClass < spec.classes.length; candidateClass += 1) {
      if (allowedClassIds && !allowedClassIds.has(candidateClass)) continue;
      const candidateScore = at(candidateClass + 4, point);
      if (candidateScore > score) {
        score = candidateScore;
        classId = candidateClass;
      }
    }
    if (classId < 0 || score < spec.threshold) continue;

    const centerX = at(0, point);
    const centerY = at(1, point);
    const width = at(2, point);
    const height = at(3, point);
    const x1 = Math.max(0, (centerX - width / 2 - padX) / scale);
    const y1 = Math.max(0, (centerY - height / 2 - padY) / scale);
    const x2 = Math.min(sourceWidth, (centerX + width / 2 - padX) / scale);
    const y2 = Math.min(sourceHeight, (centerY + height / 2 - padY) / scale);
    if (x2 <= x1 || y2 <= y1) continue;
    candidates.push({ x1, y1, x2, y2, score, classId, label: spec.classes[classId], group });
  }

  return nonMaxSuppression(candidates);
}

export function selectClosePhoneFallback(detections: Detection[], frameWidth: number, frameHeight: number) {
  const people = detections.filter((item) => item.classId === 0 && item.score >= 0.20);
  return detections.filter((item) => {
    if (item.classId !== 67 || item.score < 0.10) return false;
    const width = item.x2 - item.x1;
    const height = item.y2 - item.y1;
    const aspect = width / Math.max(height, 1);
    const areaRatio = (width * height) / (frameWidth * frameHeight);
    const heightRatio = height / frameHeight;
    if (aspect < 0.25 || aspect > 0.85 || areaRatio < 0.035 || areaRatio > 0.30 || heightRatio < 0.20 || heightRatio > 0.85) {
      return false;
    }
    const centerX = (item.x1 + item.x2) / 2;
    const centerY = (item.y1 + item.y2) / 2;
    return people.some((person) => {
      const personWidth = person.x2 - person.x1;
      const personHeight = person.y2 - person.y1;
      return centerX >= person.x1 - personWidth * 0.08 && centerX <= person.x2 + personWidth * 0.08
        && centerY >= person.y1 - personHeight * 0.08 && centerY <= person.y2 + personHeight * 0.08;
    });
  });
}

export function phoneIsHeld(phone: Detection, people: Detection[]) {
  return associatePhonesToPeople([phone], people).length > 0;
}

export type PhoneOwner = {
  phone: Detection;
  person: Detection;
  personIndex: number;
  score: number;
};

export function associatePhonesToPeople(phones: Detection[], people: Detection[]): PhoneOwner[] {
  const owners: PhoneOwner[] = [];
  for (const phone of phones) {
    const phoneX = (phone.x1 + phone.x2) / 2;
    const phoneY = (phone.y1 + phone.y2) / 2;
    let best: PhoneOwner | null = null;

    people.forEach((person, personIndex) => {
      const width = Math.max(1, person.x2 - person.x1);
      const height = Math.max(1, person.y2 - person.y1);
      if (phoneY > person.y1 + height * 0.90) return;
      const centerX = (person.x1 + person.x2) / 2;
      const centerY = (person.y1 + person.y2) / 2;
      const inside = phoneX >= person.x1 - width * 0.35 && phoneX <= person.x2 + width * 0.35
        && phoneY >= person.y1 - height * 0.15 && phoneY <= person.y1 + height * 0.88;
      const overlap = overlapRatio(person, phone);
      if (!inside && overlap <= 0.06) return;
      let score = ((phoneX - centerX) / width) ** 2 + ((phoneY - centerY) / height) ** 2;
      if (phoneX >= person.x1 && phoneX <= person.x2 && phoneY >= person.y1 && phoneY <= person.y2) score -= 0.30;
      score -= Math.min(overlap, 1) * 0.20;
      if (score > 0.72 || (best && score >= best.score)) return;
      best = { phone, person, personIndex, score };
    });

    if (best) owners.push(best);
  }
  return owners;
}

export function classifyPhoneUse(phones: Detection[], people: Detection[]) {
  const owners = associatePhonesToPeople(phones, people);
  const assignedPhones = new Set(owners.map((owner) => owner.phone));
  const unassignedClosePhone = phones.some(
    (phone) => phone.group === 'phoneFallback' && !assignedPhones.has(phone),
  );
  const sitting = owners.some((owner) => owner.person.classId === 0);
  const standing = owners.some((owner) => owner.person.classId === 1);
  const unknown = unassignedClosePhone || owners.some((owner) => ![0, 1].includes(owner.person.classId));
  return { held: owners.length > 0 || unassignedClosePhone, sitting, standing, unknown, owners };
}

function dangerBelongsToPerson(item: Detection, people: Detection[]) {
  if (![0, 5, 6, 7, 8].includes(item.classId)) return true;
  if (!people.length) return false;
  const centerX = (item.x1 + item.x2) / 2;
  const centerY = (item.y1 + item.y2) / 2;
  return people.some((person) => {
    const width = Math.max(1, person.x2 - person.x1);
    const height = Math.max(1, person.y2 - person.y1);
    if (item.classId === 0) {
      return centerX >= person.x1 - width * 0.08 && centerX <= person.x2 + width * 0.08
        && centerY >= person.y1 - height * 0.08 && centerY <= person.y1 + height * 0.48;
    }
    const centerNearPerson = centerX >= person.x1 - width * 0.20 && centerX <= person.x2 + width * 0.20
      && centerY >= person.y1 - height * 0.12 && centerY <= person.y2 + height * 0.08;
    return centerNearPerson || overlapRatio(item, person) >= 0.12;
  });
}

export function filterDangerousDetections(
  weapons: Detection[],
  phones: Detection[],
  people?: Detection[],
) {
  return weapons.filter((item) => {
    if (item.classId === 4 || item.score < (WEAPON_THRESHOLDS[item.classId] ?? 0.40)) return false;
    if (people && !dangerBelongsToPerson(item, people)) return false;
    const conflictingPhones = phones.filter((phone) => overlapRatio(item, phone) > 0.08);
    if ((item.classId === 3 || item.classId === 8) && conflictingPhones.some((phone) => phone.group === 'phoneFallback')) return false;
    if (item.classId === 8 && conflictingPhones.some((phone) => phone.score >= 0.45)) return false;
    if (item.classId === 3 && conflictingPhones.some((phone) => phone.score >= Math.max(0.65, item.score + 0.10))) return false;
    return true;
  });
}

export function drawDetections(context: CanvasRenderingContext2D, detections: Detection[]) {
  const colors: Record<ModelKey, string> = {
    phone: '#a78bfa',
    phoneFallback: '#c4b5fd',
    posture: '#38d9ff',
    weapon: '#ff496c',
  };
  context.font = '700 14px Arial';
  context.textBaseline = 'top';
  for (const item of detections) {
    const color = colors[item.group];
    context.strokeStyle = color;
    context.lineWidth = 3;
    context.strokeRect(item.x1, item.y1, item.x2 - item.x1, item.y2 - item.y1);
    const label = `${item.label} ${Math.round(item.score * 100)}%`;
    const labelWidth = context.measureText(label).width + 16;
    const top = Math.max(0, item.y1 - 27);
    context.fillStyle = color;
    context.fillRect(item.x1, top, labelWidth, 25);
    context.fillStyle = '#06101c';
    context.fillText(label, item.x1 + 8, top + 5);
  }
}

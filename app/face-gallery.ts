import { FACE_STORAGE_KEY, parseFaceProfiles, serializeFaceProfiles, type FaceProfile } from './face-identities.ts';

const EMPTY: readonly FaceProfile[] = [];
const listeners = new Set<() => void>();
let gallery: readonly FaceProfile[] | undefined;

function loadGallery() {
  return parseFaceProfiles(window.localStorage.getItem(FACE_STORAGE_KEY));
}

export function faceGallerySnapshot() {
  if (!gallery) {
    try {
      gallery = loadGallery();
    } catch {
      gallery = EMPTY;
    }
  }
  return gallery;
}

export function emptyFaceGallery() {
  return EMPTY;
}

function publish(next: readonly FaceProfile[] | undefined) {
  gallery = next;
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.storageArea === window.localStorage && (event.key === FACE_STORAGE_KEY || event.key === null)) {
    publish(undefined);
  }
}

export function subscribeFaceGallery(listener: () => void) {
  if (listeners.size === 0) {
    gallery = undefined;
    window.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

export async function updateFaceGallery(update: (current: readonly FaceProfile[]) => readonly FaceProfile[] | null) {
  function write() {
    const next = update(loadGallery());
    if (!next) return;
    if (next.length) window.localStorage.setItem(FACE_STORAGE_KEY, serializeFaceProfiles(next));
    else window.localStorage.removeItem(FACE_STORAGE_KEY);
    publish(next);
  }
  if (navigator.locks) await navigator.locks.request(FACE_STORAGE_KEY, write);
  else write();
}

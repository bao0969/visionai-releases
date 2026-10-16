/**
 * One-at-a-time access to the main ONNX Runtime instance.
 *
 * Every session of the main runtime (COCO detector, phone verifier, …) lives in
 * one WebAssembly instance, and on the WebGPU path that instance is the Asyncify
 * build: while one session awaits the GPU inside create/run, a second session
 * entering the same instance corrupts its state. That is what a plugged-in USB
 * camera exposed. The detection loop starts running COCO while the optional
 * phone verifier is still being created and probed in the background; with the
 * laptop camera the two happened not to overlap, with a slower-starting 4K USB
 * camera they always did, and the result was "memory access out of bounds",
 * a verifier probe failing inside WebGPU pipeline creation, and an inference
 * timeout that stopped the camera.
 *
 * Downloads stay outside the lock; only work that enters the runtime (session
 * create, probe, run, release) is serialized. A task that throws releases the
 * lock like one that resolves.
 */
export type OrtLock = Readonly<{ run<T>(task: () => Promise<T>): Promise<T> }>;

export function createOrtLock(): OrtLock {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task, task);
      // The next task waits for this one to settle, never for its outcome.
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

/**
 * Run `start` under the lock, answering the caller as soon as `start` settles,
 * but keep the lock until `settled()` has settled too. A deadline (inference
 * timeout) must answer the detection loop on time without letting the next
 * session enter while the timed-out run is still executing inside the runtime.
 * The deadline also starts only once the task holds the lock, so waiting behind
 * a background model load never counts as a slow inference.
 */
export function lockedRun<T>(lock: OrtLock, start: () => Promise<T>, settled: () => Promise<unknown> = async () => undefined): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    void lock.run(async () => {
      const answer = Promise.resolve().then(start);   // a synchronous throw still answers the caller
      answer.then(resolve, reject);
      await Promise.allSettled([answer]);
      await Promise.allSettled([settled()]);
    }).catch(() => undefined);
  });
}

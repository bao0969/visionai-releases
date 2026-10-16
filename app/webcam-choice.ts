/**
 * Which webcam the dashboard opens.
 *
 * A laptop with a USB camera plugged in has two video inputs, and the browser's
 * default is almost always the built-in one. The dashboard used to open that
 * default on every page load: picking the USB camera only lasted until the next
 * reload, and before camera permission is granted the picker could not even show
 * camera names. The operator plugged in a 4K USB camera and kept getting the
 * laptop's front camera.
 *
 * Now the camera that actually opened is remembered (device id and label; USB
 * device ids can change between sessions or after re-plugging, labels do not),
 * and when nothing is remembered an external camera is preferred over one whose
 * label says it is built into the laptop.
 */

export const WEBCAM_CHOICE_KEY = 'visionai.webcam.choice.v1';

export type WebcamChoice = Readonly<{ deviceId: string; label: string }>;
type VideoInput = Readonly<{ deviceId: string; label: string }>;

/** Labels Windows/macOS/Chrome give to cameras built into the machine. */
const BUILT_IN_CAMERA = /integrated|built-?in|internal|facetime|wide vision|front camera|user facing|truevision/i;

export function isBuiltInCamera(label: string) {
  return BUILT_IN_CAMERA.test(label);
}

export function parseWebcamChoice(raw: string | null): WebcamChoice | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<WebcamChoice>;
    if (typeof value.deviceId !== 'string' || typeof value.label !== 'string') return null;
    if (!value.deviceId && !value.label) return null;
    return { deviceId: value.deviceId.slice(0, 512), label: value.label.slice(0, 256) };
  } catch {
    return null;
  }
}

export function serializeWebcamChoice(choice: WebcamChoice) {
  return JSON.stringify({ deviceId: choice.deviceId, label: choice.label });
}

/**
 * The device id to select, given the current inputs. Before permission is
 * granted browsers report empty ids and labels; then nothing can be matched and
 * the result is '' (open the browser default and learn the real list after).
 */
export function pickWebcam(devices: readonly VideoInput[], current: string, remembered: WebcamChoice | null): string {
  const usable = devices.filter((device) => device.deviceId);
  if (current && usable.some((device) => device.deviceId === current)) return current;
  if (remembered) {
    const byId = remembered.deviceId && usable.find((device) => device.deviceId === remembered.deviceId);
    if (byId) return byId.deviceId;
    const byLabel = remembered.label && usable.find((device) => device.label === remembered.label);
    if (byLabel) return byLabel.deviceId;
  }
  const external = usable.find((device) => device.label && !isBuiltInCamera(device.label));
  if (external && usable.some((device) => isBuiltInCamera(device.label))) return external.deviceId;
  return usable[0]?.deviceId || '';
}

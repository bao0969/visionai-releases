/**
 * Which kind of video the dashboard is watching.
 *
 * Moved out of app/page.tsx so the camera controls can be a component without
 * importing a type back out of the file they were lifted from. It is a domain
 * type — `startCamera()` branches on it — so it lives here rather than in the
 * presentational component that happens to render the picker.
 *
 * `rtsp` is only reachable in the Electron build: it needs a local FFmpeg
 * process, which the hosted web deployment has no way to spawn.
 */
export type VideoSource = 'webcam' | 'imou' | 'rtsp';

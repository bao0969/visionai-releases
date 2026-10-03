import assert from 'node:assert/strict';
import test from 'node:test';
import {
  boxIou,
  createIntrusionTrackerState,
  DEFAULT_INTRUSION_POLYGON,
  footpoint,
  parseIntrusionZoneConfig,
  pointInPolygon,
  rectangleToNormalizedPolygon,
  serializeIntrusionZoneConfig,
  updateIntrusionTracks,
  validateNormalizedPolygon,
} from './spatial-events.ts';

// These boxes overlap enough to remain one IoU track while their bottom-center
// footpoint crosses the default zone's x=0.20 boundary.
const outside = { x1: 125, y1: 100, x2: 225, y2: 500 };
const inside = { x1: 180, y1: 100, x2: 280, y2: 500 };
const jitteredInside = { x1: 188, y1: 105, x2: 288, y2: 502 };

test('polygon validation rejects malformed, tiny, repeated, and self-crossing zones', () => {
  assert.equal(validateNormalizedPolygon([{ x: 0, y: 0 }, { x: 1, y: 1 }]).valid, false);
  assert.equal(validateNormalizedPolygon([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 1 }]).valid, false);
  assert.equal(validateNormalizedPolygon([{ x: 0, y: 0 }, { x: 0.01, y: 0 }, { x: 0, y: 0.01 }]).valid, false);
  assert.equal(validateNormalizedPolygon([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 1, y: 0 }]).valid, false);
  assert.equal(validateNormalizedPolygon([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 0 }]).valid, false);
  assert.equal(validateNormalizedPolygon(DEFAULT_INTRUSION_POLYGON).valid, true);
});

test('rectangle builder validates bounds and minimum dimensions strictly', () => {
  assert.equal(rectangleToNormalizedPolygon(20, 20, 60, 70).valid, true);
  assert.equal(rectangleToNormalizedPolygon(98, 20, 5, 20).valid, false);
  assert.equal(rectangleToNormalizedPolygon(20, 20, 4.99, 70).valid, false);
  assert.equal(rectangleToNormalizedPolygon(Number.NaN, 20, 60, 70).valid, false);
});

test('browser config is disabled by default and malformed storage fails closed', () => {
  const absent = parseIntrusionZoneConfig(null);
  assert.equal(absent.valid, true);
  assert.equal(absent.config.enabled, false);
  assert.equal(absent.restored, false);

  const corrupt = parseIntrusionZoneConfig('{broken');
  assert.equal(corrupt.valid, false);
  assert.equal(corrupt.config.enabled, false);

  const serialized = serializeIntrusionZoneConfig({
    version: 1,
    enabled: true,
    polygon: DEFAULT_INTRUSION_POLYGON,
  });
  const restored = parseIntrusionZoneConfig(serialized);
  assert.equal(restored.valid, true);
  assert.equal(restored.config.enabled, true);
  assert.equal(restored.restored, true);
});

test('point-in-polygon includes the boundary and footpoint uses box bottom center', () => {
  assert.equal(pointInPolygon({ x: 0.5, y: 0.5 }, DEFAULT_INTRUSION_POLYGON), true);
  assert.equal(pointInPolygon({ x: 0.2, y: 0.5 }, DEFAULT_INTRUSION_POLYGON), true);
  assert.equal(pointInPolygon({ x: 0.1, y: 0.5 }, DEFAULT_INTRUSION_POLYGON), false);
  assert.deepEqual(footpoint(inside, 1000, 1000), { x: 0.23, y: 0.5 });
  assert.ok(boxIou(inside, jitteredInside) > 0.7);
});

test('jitter keeps one track and a crossed boundary needs two observations over 0.8 seconds', () => {
  let state = createIntrusionTrackerState();
  let result = updateIntrusionTracks(state, [outside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 0);
  state = result.state;
  result = updateIntrusionTracks(state, [inside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 100);
  state = result.state;
  assert.equal(result.events.length, 0);
  result = updateIntrusionTracks(state, [jitteredInside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 901);
  assert.deepEqual(result.events.map((event) => event.trackId), [1]);
  assert.deepEqual(result.activeTrackIds, [1]);
  assert.equal(result.state.tracks.length, 1);
});

test('a person first seen inside must remain for 1.5 seconds', () => {
  let state = createIntrusionTrackerState();
  let result = updateIntrusionTracks(state, [inside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 0);
  state = result.state;
  result = updateIntrusionTracks(state, [jitteredInside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 900);
  state = result.state;
  assert.equal(result.events.length, 0);
  result = updateIntrusionTracks(state, [inside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 1501);
  assert.equal(result.events.length, 1);
});

test('a short inference gap preserves identity, but a TTL gap starts a new track', () => {
  let state = createIntrusionTrackerState();
  state = updateIntrusionTracks(state, [outside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 0).state;
  state = updateIntrusionTracks(state, [inside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 100).state;
  state = updateIntrusionTracks(state, [], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 700).state;
  let result = updateIntrusionTracks(state, [jitteredInside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 901);
  assert.deepEqual(result.events.map((event) => event.trackId), [1]);

  state = result.state;
  result = updateIntrusionTracks(state, [], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 2_600);
  assert.equal(result.state.tracks.length, 0);
  result = updateIntrusionTracks(result.state, [inside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 2_601);
  assert.equal(result.state.tracks[0].id, 2);
  assert.equal(result.events.length, 0);
});

test('an exit resets confirmation so a later entry becomes a distinct event', () => {
  let state = createIntrusionTrackerState();
  state = updateIntrusionTracks(state, [outside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 0).state;
  state = updateIntrusionTracks(state, [inside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 100).state;
  let result = updateIntrusionTracks(state, [jitteredInside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 901);
  state = result.state;
  assert.equal(result.events.length, 1);
  state = updateIntrusionTracks(state, [outside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 1_000).state;
  state = updateIntrusionTracks(state, [inside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 1_100).state;
  result = updateIntrusionTracks(state, [jitteredInside], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 1_901);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].trackId, 1);
});

// The decision engine looks intruders up by the posture tracker's id, and every
// other alert names people by it. The intrusion tracker used to number people on
// its own, so its "người #1" could be the person everything else called #7.
test('a person carrying a track id keeps that id in intrusion events', () => {
  const withId = (box: typeof inside, trackId: number) => ({ ...box, trackId });
  let state = createIntrusionTrackerState();
  state = updateIntrusionTracks(state, [withId(outside, 7)], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 0).state;
  state = updateIntrusionTracks(state, [withId(inside, 7)], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 100).state;
  const result = updateIntrusionTracks(state, [withId(jitteredInside, 7)], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 901);
  assert.deepEqual(result.events.map((event) => event.trackId), [7]);
  assert.deepEqual(result.activeTrackIds, [7]);
});

test('identity comes from the track id, not from box overlap', () => {
  const far = { x1: 600, y1: 100, x2: 700, y2: 500 };
  let state = createIntrusionTrackerState();
  // Same person (id 3) jumps across the frame between two scans: still one track.
  state = updateIntrusionTracks(state, [{ ...inside, trackId: 3 }], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 0).state;
  let result = updateIntrusionTracks(state, [{ ...far, trackId: 3 }], DEFAULT_INTRUSION_POLYGON, 1000, 1000, 400);
  assert.deepEqual(result.state.tracks.map((track) => track.id), [3]);
  // A different person (id 4) in the old place does not inherit id 3's dwell;
  // id 3 has been inside for 1.6s and is the only one confirmed.
  result = updateIntrusionTracks(result.state, [{ ...jitteredInside, trackId: 4 }, { ...far, trackId: 3 }],
    DEFAULT_INTRUSION_POLYGON, 1000, 1000, 1_600);
  assert.deepEqual(result.events.map((event) => event.trackId), [3]);
  assert.deepEqual(result.activeTrackIds, [3]);
  assert.deepEqual(result.state.tracks.map((track) => track.id).sort(), [3, 4]);
});

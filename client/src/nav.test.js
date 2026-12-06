// @vitest-environment happy-dom
// Live guidance math: where am I on the route, what is the next turn, and how
// much is left. Google-Maps-like numbers, computed locally from the Mapbox
// geometry — no extra API call while driving.
import { describe, it, expect } from 'vitest';
import { routeProgress, remainingRoute, routeBearing } from './nav.js';

// A straight north-bound line: 0.01° lat per point ≈ 1.11 km per step.
const LINE = [[120.23, 16.03], [120.23, 16.04], [120.23, 16.05], [120.23, 16.06], [120.23, 16.07]];
const STEPS = [
  { instruction: 'Head north on Judge Jose de Venecia Ave.', distanceM: 2220, maneuver: 'depart', modifier: 'straight' },
  { instruction: 'Turn right onto MacArthur Highway.', distanceM: 2220, maneuver: 'turn', modifier: 'right' },
];
const BASE = { coordinates: LINE, steps: STEPS, durationS: 600, distanceM: 4440 };

describe('routeProgress', () => {
  it('starts on the first leg and previews the upcoming turn with the full trip remaining', () => {
    const nav = routeProgress({ ...BASE, here: { lng: 120.23, lat: 16.03 } });
    expect(nav.arrived).toBe(false);
    expect(nav.stepIndex).toBe(0);
    expect(nav.nextStepIndex).toBe(1);
    expect(nav.nextInstruction).toBe('Turn right onto MacArthur Highway.');
    expect(nav.remainingM).toBeCloseTo(4440, -1);
    expect(nav.remainingS).toBeCloseTo(600, -1);
  });

  it('advances to the next turn once the first leg is behind you', () => {
    const nav = routeProgress({ ...BASE, here: { lng: 120.23, lat: 16.055 } });
    expect(nav.stepIndex).toBe(1);
    expect(nav.nextStepIndex).toBe(1);
    expect(nav.nextInstruction).toBe('Turn right onto MacArthur Highway.');
    // 0.015° left of the 0.02° second leg ≈ 1.67 km
    expect(nav.toStepM).toBeGreaterThan(1500);
    expect(nav.toStepM).toBeLessThan(1800);
    expect(nav.remainingM).toBeGreaterThan(1500);
    expect(nav.remainingM).toBeLessThan(1800);
  });

  it('counts the trip as arrived at the destination', () => {
    const nav = routeProgress({ ...BASE, here: { lng: 120.23, lat: 16.07 } });
    expect(nav.arrived).toBe(true);
    expect(nav.remainingM).toBeLessThan(40);
    expect(nav.remainingS).toBeLessThan(10);
  });

  it('treats a dropped off-route fix as still following the route', () => {
    // 30 m east of the start — the nearest point is the start, not the end.
    const nav = routeProgress({ ...BASE, here: { lng: 120.2303, lat: 16.03 } });
    expect(nav.stepIndex).toBe(0);
    expect(nav.nextStepIndex).toBe(1);
    expect(nav.remainingM).toBeGreaterThan(4300);
  });

  it('returns null instead of guessing when there is no route line', () => {
    expect(routeProgress({ ...BASE, coordinates: [[120.23, 16.03]], here: { lng: 120.23, lat: 16.03 } })).toBeNull();
    expect(routeProgress({ ...BASE, coordinates: null, here: { lng: 120.23, lat: 16.03 } })).toBeNull();
  });

  it('counts down Mapbox step durations, not a flat distance ratio', () => {
    // The second leg is short on time even though it is where the car is now;
    // a distance-only ratio would report ~225 s for the remaining trip.
    const timed = {
      ...BASE,
      steps: [
        { ...STEPS[0], durationS: 480 },
        { ...STEPS[1], durationS: 120 },
      ],
    };
    const nav = routeProgress({ ...timed, here: { lng: 120.23, lat: 16.055 } });
    expect(nav.stepIndex).toBe(1);
    // 1665 m of the 2220 m second leg left, at its own 120 s pace: ~90 s.
    expect(nav.remainingS).toBeGreaterThan(80);
    expect(nav.remainingS).toBeLessThan(100);
  });
});

describe('remainingRoute', () => {
  it('returns the full route at the start or when location is missing', () => {
    expect(remainingRoute(LINE, { lng: 120.23, lat: 16.03 })).toEqual(LINE);
    expect(remainingRoute(LINE, null)).toEqual(LINE);
    expect(remainingRoute([], { lng: 120.23, lat: 16.03 })).toEqual([]);
  });

  it('trims passed segments behind the current position and starts from the projected point', () => {
    const rem = remainingRoute(LINE, { lng: 120.23, lat: 16.055 });
    expect(rem).toHaveLength(3);
    expect(rem[0][0]).toBeCloseTo(120.23, 5);
    expect(rem[0][1]).toBeCloseTo(16.055, 5);
    expect(rem[1]).toEqual([120.23, 16.06]);
    expect(rem[2]).toEqual([120.23, 16.07]);
  });

  it('keeps at least two coordinates at the destination so the line remains valid', () => {
    const rem = remainingRoute(LINE, { lng: 120.23, lat: 16.07 });
    expect(rem.length).toBeGreaterThanOrEqual(2);
    expect(rem.at(-1)).toEqual([120.23, 16.07]);
  });
});

describe('routeBearing', () => {
  it('points along the direction of travel as a compass heading', () => {
    // North-bound line: heading 0° (north is up).
    expect(routeBearing(LINE, { lng: 120.23, lat: 16.04 })).toBeCloseTo(0, 0);
    // East-bound line: heading ~90°.
    const east = [[120.23, 16.03], [120.24, 16.03]];
    expect(routeBearing(east, { lng: 120.235, lat: 16.03 })).toBeGreaterThan(80);
    expect(routeBearing(east, { lng: 120.235, lat: 16.03 })).toBeLessThan(100);
  });

  it('blends the heading through a corner instead of snapping to the new leg', () => {
    // West, then north: the bearing turns from 270° toward 0° across the corner.
    const corner = [[120.23, 16.03], [120.22, 16.03], [120.22, 16.04]];
    const atCorner = routeBearing(corner, { lng: 120.22001, lat: 16.03 });
    expect(atCorner).toBeGreaterThan(270);
    expect(atCorner).toBeLessThan(340);
    // Well onto the north leg it has settled on 0°.
    expect(routeBearing(corner, { lng: 120.22, lat: 16.035 })).toBeCloseTo(0, 0);
  });

  it('falls back to the first leg heading when there is no usable fix', () => {
    expect(routeBearing(LINE, null)).toBeCloseTo(0, 0);
    expect(routeBearing([[120.23, 16.03]], { lng: 120.23, lat: 16.03 })).toBe(0);
  });
});

// @vitest-environment happy-dom
// The Directions button must guide inside the app: Mapbox route, driving time,
// and a readable turn list — never a Google Maps tab.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

const fetchRoute = vi.hoisted(() => vi.fn());

vi.mock('../directions.js', () => ({
  fetchRoute,
  routeDistanceLabel: m => (Math.round(m) < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`),
  routeDurationLabel: s => `${Math.max(1, Math.round(s / 60))} min`,
}));
vi.mock('../staticMap.js', () => ({ mapboxToken: () => 'pk.test' }));

const routeProps = vi.hoisted(() => ({ routes: [], routeStyles: [], markers: [], centers: [], zooms: [], viewports: [], onUserPan: null }));
vi.mock('@/components/ui/map', () => {
  const React2 = require('react');
  return {
    Map: ({ viewport, onUserPan, children }) => {
      routeProps.centers.push(viewport?.center);
      routeProps.zooms.push(viewport?.zoom);
      routeProps.viewports.push(viewport);
      routeProps.onUserPan = onUserPan;
      return React2.createElement('div', { 'data-testid': 'route-map' }, children);
    },
    MapRoute: ({ id, coordinates, color, opacity }) => {
      routeProps.routes.push(coordinates);
      routeProps.routeStyles.push({ id, color, opacity });
      return React2.createElement('div', { 'data-testid': 'route-line' });
    },
    MapMarker: ({ longitude, latitude, children }) => {
      routeProps.markers.push({ longitude, latitude });
      return React2.createElement('div', { 'data-marker': true }, children);
    },
    MarkerContent: ({ children }) => React2.createElement('div', null, children),
  };
});

import RouteSheet from './RouteSheet.jsx';

const PLACE = { id: 'p1', name: 'Patar White Sand Beach', lng: 119.89, lat: 16.32 };
const FROM = { lng: 120.23, lat: 16.03 };
const ROUTE = {
  coordinates: [[120.23, 16.03], [120.1, 16.2], [119.89, 16.32]],
  distanceM: 6400,
  durationS: 745,
  steps: [
    { instruction: 'Drive north on Judge Jose de Venecia Ave.', distanceM: 420, maneuver: 'depart', modifier: 'straight' },
    { instruction: 'Turn right onto MacArthur Highway.', distanceM: 5980, maneuver: 'turn', modifier: 'right' },
  ],
};

async function mount(props){
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await React.act(async () => { root.render(<RouteSheet {...props} />); });
  await React.act(async () => { await Promise.resolve(); });
  return { container, root };
}

beforeEach(() => {
  fetchRoute.mockReset();
  routeProps.routes.length = 0;
  routeProps.routeStyles.length = 0;
  routeProps.markers.length = 0;
  routeProps.centers.length = 0;
  routeProps.zooms.length = 0;
  routeProps.viewports.length = 0;
  routeProps.onUserPan = null;
  document.body.innerHTML = '';
});

describe('RouteSheet', () => {
  it('draws the Mapbox route and lists the turns with drive time', async () => {
    fetchRoute.mockResolvedValue(ROUTE);
    const { container } = await mount({ place: PLACE, coords: FROM, hasFix: true, onClose: () => {} });

    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(fetchRoute.mock.calls[0][0]).toMatchObject({ from: FROM, to: { lng: PLACE.lng, lat: PLACE.lat } });
    expect(container.querySelector('[data-testid="route-summary"]').textContent).toContain('12 min');
    expect(container.querySelector('[data-testid="route-summary"]').textContent).toContain('6.4 km');
    expect(routeProps.routes[0]).toHaveLength(3);
    const steps = container.querySelectorAll('[data-testid="route-step"]');
    expect(steps).toHaveLength(2);
    expect(steps[1].textContent).toContain('Turn right onto MacArthur Highway.');
    expect(steps[1].textContent).toContain('6.0 km');
    expect(steps[1].className).toContain('is-next');
    expect(container.querySelector('[data-testid="route-loading"]')).toBeNull();
  });

  it('closes from its own button', async () => {
    fetchRoute.mockResolvedValue(ROUTE);
    const onClose = vi.fn();
    const { container } = await mount({ place: PLACE, coords: FROM, hasFix: true, onClose });
    await React.act(async () => {
      container.querySelector('[data-testid="route-close"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows a readable failure and retries instead of leaving a blank sheet', async () => {
    fetchRoute.mockRejectedValueOnce(new Error('Could not get a route — check your connection and try again.'));
    const { container } = await mount({ place: PLACE, coords: FROM, hasFix: true, onClose: () => {} });

    const error = container.querySelector('[data-testid="route-error"]');
    expect(error.textContent).toContain('check your connection');

    fetchRoute.mockResolvedValueOnce(ROUTE);
    await React.act(async () => {
      container.querySelector('[data-testid="route-retry"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    await React.act(async () => { await Promise.resolve(); });

    expect(container.querySelector('[data-testid="route-error"]')).toBeNull();
    expect(container.querySelectorAll('[data-testid="route-step"]')).toHaveLength(2);
  });

  it('asks for location instead of routing from the province fallback point', async () => {
    const { container } = await mount({ place: PLACE, coords: FROM, hasFix: false, onClose: () => {} });
    expect(fetchRoute).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="route-needs-fix"]').textContent).toMatch(/location/i);
  });

  it('can trigger a fresh location request instead of only telling the traveler to turn it on', async () => {
    const requestFix = vi.fn(() => true);
    const { container } = await mount({ place: PLACE, coords: FROM, hasFix: false, onClose: () => {}, requestFix });

    const btn = container.querySelector('[data-testid="route-request-fix"]');
    expect(btn).not.toBeNull();
    await React.act(async () => {
      btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    expect(requestFix).toHaveBeenCalledTimes(1);
  });
});

describe('RouteSheet live guidance', () => {
  const DEST = { id: 'p2', name: 'Dagupan Bangus Market', lng: 120.23, lat: 16.07 };
  const LIVE = {
    coordinates: [[120.23, 16.03], [120.23, 16.04], [120.23, 16.05], [120.23, 16.06], [120.23, 16.07]],
    distanceM: 4440,
    durationS: 600,
    steps: [
      { instruction: 'Head north on Judge Jose de Venecia Ave.', distanceM: 2220, maneuver: 'depart', modifier: 'straight' },
      { instruction: 'Turn right onto MacArthur Highway.', distanceM: 2220, maneuver: 'turn', modifier: 'right' },
    ],
  };
  const at = lat => ({ lng: 120.23, lat });

  it('pins the destination where the route ends, not the raw place point', async () => {
    fetchRoute.mockResolvedValue({
      coordinates: [[120.23, 16.03], [120.24, 16.05], [120.25, 16.06]],
      distanceM: 3000,
      durationS: 300,
      steps: [{ instruction: 'Head north.', distanceM: 3000, maneuver: 'depart', modifier: 'straight' }],
    });
    await mount({ place: { id: 'p3', name: 'Far Beach', lng: 120.3, lat: 16.1 }, coords: at(16.03), hasFix: true, onClose: () => {} });

    // Mapbox snaps to the nearest road; the pin must sit on that end point.
    expect(routeProps.markers.at(-1)).toEqual({ longitude: 120.25, latitude: 16.06 });
  });

  it('follows the blue dot and calls out the next turn as you drive', async () => {
    fetchRoute.mockResolvedValue(LIVE);
    const { container, root } = await mount({ place: DEST, coords: at(16.03), hasFix: true, onClose: () => {} });

    const turn = container.querySelector('[data-testid="nav-turn"]');
    expect(turn.textContent).toContain('Turn right onto MacArthur Highway.');
    expect(turn.textContent).toContain('in 2.2 km');
    // The map is centred on the traveler, not the whole province.
    expect(routeProps.centers.at(-1)).toEqual([120.23, 16.03]);
    expect(routeProps.zooms.at(-1)).toBeGreaterThan(14);

    await React.act(async () => { root.render(<RouteSheet place={DEST} coords={at(16.055)} hasFix onClose={() => {}}/>); });
    expect(container.querySelector('[data-testid="nav-turn"]').textContent).toContain('Turn right onto MacArthur Highway.');
    expect(container.querySelector('[data-testid="nav-turn"]').textContent).toContain('in 1.7 km');
    expect(container.querySelector('[data-testid="route-summary"]').textContent).toContain('4 min');
    expect(routeProps.centers.at(-1)).toEqual([120.23, 16.055]);

    await React.act(async () => { root.render(<RouteSheet place={DEST} coords={at(16.07)} hasFix onClose={() => {}}/>); });
    expect(container.querySelector('[data-testid="nav-arrived"]').textContent).toMatch(/arrived/i);

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('shows only the turns still ahead', async () => {
    fetchRoute.mockResolvedValue(LIVE);
    const { container, root } = await mount({ place: DEST, coords: at(16.055), hasFix: true, onClose: () => {} });

    const steps = container.querySelectorAll('[data-testid="route-step"]');
    expect(steps).toHaveLength(1);
    expect(steps[0].textContent).toContain('Turn right onto MacArthur Highway.');
    expect(steps[0].className).toContain('is-next');

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('shows Recenter after user pan and toggles route Overview', async () => {
    fetchRoute.mockResolvedValue(LIVE);
    const { container, root } = await mount({ place: DEST, coords: at(16.03), hasFix: true, onClose: () => {} });

    expect(container.querySelector('[data-testid="nav-recenter"]')).toBeNull();
    await React.act(async () => { routeProps.onUserPan?.(); });
    const recenter = container.querySelector('[data-testid="nav-recenter"]');
    expect(recenter).not.toBeNull();

    await React.act(async () => {
      recenter.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="nav-recenter"]')).toBeNull();

    const overviewBtn = container.querySelector('[data-testid="nav-overview"]');
    expect(overviewBtn).not.toBeNull();
    await React.act(async () => {
      overviewBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    expect(routeProps.centers.at(-1)).toEqual([120.23, 16.05]);
    expect(routeProps.viewports.at(-1)?.ease).toBe(true);
    // Overview stays north-up: no heading-up bearing and no look-ahead padding.
    expect(routeProps.viewports.at(-1)?.bearing).toBeUndefined();
    expect(routeProps.viewports.at(-1)?.padding).toBeUndefined();

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('rotates the map heading-up with a forward look-ahead while guiding', async () => {
    fetchRoute.mockResolvedValue(LIVE);
    await mount({ place: DEST, coords: at(16.04), hasFix: true, onClose: () => {} });

    const vp = routeProps.viewports.at(-1);
    // North-bound route → the map turns so heading (north) points up.
    expect(typeof vp.bearing).toBe('number');
    expect(vp.bearing).toBeCloseTo(0, 1);
    // The dot sits a little below centre so more road ahead is visible.
    expect(vp.padding).toEqual({ top: 90 });
    // Padding shifts the camera, not the puck — the dot keeps its true fix.
    expect(routeProps.centers.at(-1)).toEqual([120.23, 16.04]);
  });

  it('draws dot-only GPS puck, full-opacity casing, trims passed route, and smoothly interpolates small GPS updates', async () => {
    fetchRoute.mockResolvedValue(LIVE);
    const rafQueue = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    const origPerfNow = performance.now.bind(performance);
    let nowMs = 0;
    globalThis.requestAnimationFrame = cb => { rafQueue.push(cb); return rafQueue.length; };
    globalThis.cancelAnimationFrame = () => {};
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    try {
      const { container, root } = await mount({ place: DEST, coords: at(16.03), hasFix: true, onClose: () => {} });

      // Dot-only pin: no directional cone or arrow SVG inside .route-puck
      expect(container.querySelector('.route-puck-cone')).toBeNull();
      const puck = container.querySelector('.route-puck');
      expect(puck).not.toBeNull();
      expect(puck.querySelector('svg')).toBeNull();

      // Full-opacity route casing (#0B47A1 border + #1A73E8 core)
      expect(routeProps.routeStyles.slice(-2)).toEqual([
        { id: 'lakbai-route-casing', color: '#0B47A1', opacity: 1 },
        { id: 'lakbai-directions', color: '#1A73E8', opacity: 1 },
      ]);

      // Move 0.001 deg (~111 m, within snap threshold) so RAF interpolates smoothly
      await React.act(async () => { root.render(<RouteSheet place={DEST} coords={at(16.031)} hasFix onClose={() => {}}/>); });
      expect(rafQueue.length).toBeGreaterThan(0);

      // Mid-animation at 250ms: dot sits strictly between 16.03 and 16.031
      nowMs = 250;
      await React.act(async () => { rafQueue.shift()(250); });
      const midLat = routeProps.centers.at(-1)[1];
      expect(midLat).toBeGreaterThan(16.03);
      expect(midLat).toBeLessThan(16.031);

      // Finish animation at 500ms: dot reaches target and trims route start
      nowMs = 500;
      await React.act(async () => { rafQueue.shift()(500); });
      expect(routeProps.centers.at(-1)[1]).toBeCloseTo(16.031, 5);
      expect(routeProps.routes.at(-1)[0][1]).toBeCloseTo(16.031, 5);

      await React.act(async () => root.unmount());
      container.remove();
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
      vi.restoreAllMocks();
      void origPerfNow;
    }
  });
});

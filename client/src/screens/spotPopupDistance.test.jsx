// @vitest-environment happy-dom
// The popup shows the real road distance from the directions screen (the Mapbox
// route), never a mislabeled crow-flies guess. It keeps an estimate as a
// fallback while the route loads or when it can't be fetched, but it must never
// write "straight-line" and never measure from the fallback centre.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../AuthContext.jsx', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('../App.jsx', () => ({ FALLBACK_CENTER: { lng: 120.23, lat: 16.03 } }));
vi.mock('../store.js', () => ({ saveFavorite: vi.fn(), listFavorites: vi.fn(async () => ({ data: [] })) }));

const fetchRoute = vi.hoisted(() => vi.fn());
vi.mock('../directions.js', () => ({
  fetchRoute,
  routeDistanceLabel: m => (Math.round(m) < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`),
  routeDurationLabel: s => `${Math.max(1, Math.round(s / 60))} min`,
}));

import SpotPopup from './SpotPopup.jsx';

const SPOT = { id: 'p1', name: 'Patar Beach', lng: 119.86, lat: 16.3, categories: ['Beach'] };

async function mount(coords){
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(<SpotPopup spot={SPOT} coords={coords} pop={() => {}} push={() => {}} showToast={() => {}} user={{ id: 'u1' }} setTab={() => {}} openDirections={() => {}}/>);
  });
  await React.act(async () => { await new Promise(r => setTimeout(r, 0)); });
  return { container, async unmount(){ await React.act(async () => root.unmount()); container.remove(); } };
}

beforeEach(() => { fetchRoute.mockReset(); });

describe('SpotPopup distance', () => {
  it('shows the road distance and drive time from the route, with no straight-line label', async () => {
    fetchRoute.mockResolvedValue({ coordinates: [[119.86, 16.3], [119.86, 16.309]], distanceM: 1400, durationS: 300, steps: [] });
    const h = await mount({ lng: 119.86, lat: 16.309 });
    expect(fetchRoute).toHaveBeenCalledTimes(1);
    expect(h.container.textContent).toContain('1.4 km');
    expect(h.container.textContent).toContain('5 min');
    expect(h.container.textContent).not.toContain('straight-line');
    await h.unmount();
  });

  it('keeps a label-free estimate if the route cannot be fetched', async () => {
    fetchRoute.mockRejectedValue(new Error('Could not get a route — check your connection and try again.'));
    const h = await mount({ lng: 119.86, lat: 16.309 }); // ~1 km north (crow-flies)
    expect(h.container.textContent).toContain('1.0 km');
    expect(h.container.textContent).not.toContain('straight-line');
    await h.unmount();
  });

  it('shows no distance at all while GPS is still the fallback centre', async () => {
    const h = await mount({ lng: 120.23, lat: 16.03 });
    expect(fetchRoute).not.toHaveBeenCalled();
    expect(h.container.textContent).not.toContain('straight-line');
    expect(h.container.textContent).not.toContain('km');
    await h.unmount();
  });
});

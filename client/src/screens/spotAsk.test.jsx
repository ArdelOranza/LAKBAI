// @vitest-environment happy-dom
// "Ask LakbAI" on a place must hand the place to the chat, not open a blank chat.
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../store.js', () => ({
  saveFavorite: vi.fn(async () => ({})),
  listFavorites: vi.fn(async () => ({ data: [{ place_id: 's1' }] })),
}));
vi.mock('../AuthContext.jsx', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));
vi.mock('../App.jsx', () => ({
  FALLBACK_CENTER: { lng: 120.23, lat: 16.03 },
}));
vi.mock('../staticMap.js', () => ({
  staticMapThumb: () => null,
  placeImage: () => null,
  mapboxToken: () => 'pk.test',
}));
vi.mock('../directions.js', () => ({
  fetchRoute: vi.fn(async () => ({ coordinates: [], distanceM: 1600, durationS: 240, steps: [] })),
  routeDistanceLabel: () => '1.6 km',
  routeDurationLabel: () => '4 min',
}));

import SpotPopup from './SpotPopup.jsx';

const SPOT = { id: 's1', name: 'Villasis Plaza', lng: 120.59, lat: 15.9, categories: ['Heritage'], town: 'Villasis' };

describe('SpotPopup Ask LakbAI', () => {
  it('hands the place to the chat callback and closes the sheet', async () => {
    const askLakbAI = vi.fn();
    const pop = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await React.act(async () => {
      root.render(
        <SpotPopup spot={SPOT} coords={{ lng: 120.23, lat: 16.03 }} pop={pop} push={() => {}} setTab={() => {}} showToast={() => {}} user={{ id: 'u1' }} askLakbAI={askLakbAI}/>
      );
    });
    // Resolve listFavorites so the saved state (and the Ask button) appear.
    await React.act(async () => { await Promise.resolve(); });

    const btn = container.querySelector('[data-testid="spot-ask"]');
    expect(btn).toBeTruthy();
    await React.act(async () => {
      btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });

    expect(askLakbAI).toHaveBeenCalledTimes(1);
    expect(askLakbAI.mock.calls[0][0]).toMatchObject({ id: 's1', name: 'Villasis Plaza' });
    expect(pop).toHaveBeenCalled();

    await React.act(async () => root.unmount());
    container.remove();
  });
});

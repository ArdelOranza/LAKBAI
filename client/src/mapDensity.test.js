import { describe, it, expect } from 'vitest';
import { pinTier, densityFor, PIN_DETAIL_ZOOM, PIN_MID_ZOOM } from './mapDensity.js';

const place = (i, extra = {}) => ({
  id: 'p' + i, name: 'Place ' + i, town: 'Town' + i,
  lng: 120 + i / 100, lat: 16, ...extra,
});

describe('pinTier', () => {
  it('maps zoom to far, mid and close', () => {
    expect(pinTier(PIN_MID_ZOOM - 0.1)).toBe(0);
    expect(pinTier(PIN_MID_ZOOM)).toBe(1);
    expect(pinTier(PIN_DETAIL_ZOOM - 0.1)).toBe(1);
    expect(pinTier(PIN_DETAIL_ZOOM)).toBe(2);
  });

  it('treats an unknown zoom as close (never hide data on a bad value)', () => {
    expect(pinTier(NaN)).toBe(2);
    expect(pinTier(undefined)).toBe(2);
  });
});

describe('densityFor', () => {
  it('leaves a small set untouched at every tier', () => {
    const list = [place(1), place(2)];
    expect(densityFor(list, 0)).toBe(list);
    expect(densityFor(list, 1)).toBe(list);
    expect(densityFor(list, 2)).toBe(list);
  });

  it('caps the far view but never loses the close view', () => {
    const list = Array.from({ length: 100 }, (_, i) => place(i));
    expect(densityFor(list, 0).length).toBe(16);
    expect(densityFor(list, 1).length).toBe(48);
    expect(densityFor(list, 2).length).toBe(100);
  });

  it('surfaces curated, photographed and well-rated places first', () => {
    const plain = Array.from({ length: 20 }, (_, i) => place(i));
    const curated = place(50, { sourceKind: 'spot' });
    const photo = place(51, { photo: 'https://real/x.jpg' });
    const rated = place(52, { rating: 4.9 });
    const out = densityFor([...plain, curated, photo, rated], 0);
    expect(out).toContain(curated);
    expect(out).toContain(photo);
    expect(out).toContain(rated);
  });

  it('spreads the far view across towns instead of one cluster', () => {
    const list = Array.from({ length: 40 }, (_, i) => place(i, { town: 'Town' + (i % 8) }));
    const out = densityFor(list, 0);
    const towns = new Set(out.map(p => p.town));
    expect(towns.size).toBe(8);
  });
});

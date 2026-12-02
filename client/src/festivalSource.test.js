// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fetchFestivals, readCachedFestivals } from './festivalSource.js';
import { FESTIVALS } from './festivals.js';

beforeEach(() => {
  localStorage.clear();
});

describe('fetchFestivals', () => {
  it('returns the server list and caches it', async () => {
    const remote = [{ id: 'x1', name: 'Server Festival', town: 'Urdaneta City', month: 3, day: 21 }];
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ festivals: remote }) }));
    const out = await fetchFestivals({ fetchImpl });
    expect(out).toEqual(remote);
    expect(readCachedFestivals()).toEqual(remote);
  });

  it('falls back to the bundled list when the API is down', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('offline'); });
    const out = await fetchFestivals({ fetchImpl });
    expect(out).toBe(FESTIVALS);
  });

  it('prefers a cached server list over the bundled list on failure', async () => {
    localStorage.setItem('lakbai.festivals', JSON.stringify([{ id: 'c1', name: 'Cached', town: 'Dagupan', month: 2, day: 2 }]));
    const fetchImpl = vi.fn(async () => ({ ok: false }));
    const out = await fetchFestivals({ fetchImpl });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('Cached');
  });

  it('returns an empty list when the server intentionally has none', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ festivals: [] }) }));
    const out = await fetchFestivals({ fetchImpl });
    expect(out).toEqual([]);
  });
});
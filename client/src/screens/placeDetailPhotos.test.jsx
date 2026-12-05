// @vitest-environment happy-dom
// The traveller's "add photos" flow on a place with no photo: the action only
// appears where it helps, requires a signed-in traveller, uploads to the private
// bucket, and says "pending review" rather than pretending the photo is live.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

const auth = vi.hoisted(() => ({ user: { id: 'u1' } }));
const store = vi.hoisted(() => ({
  saveFavorite: vi.fn(async () => ({})),
  removeFavorite: vi.fn(async () => ({})),
  listFavorites: vi.fn(async () => ({ data: [] })),
  listPlaceReviews: vi.fn(async () => []),
  postReview: vi.fn(async () => ({})),
  uploadPlacePhoto: vi.fn(async (user, key, file) => ({ path: `u1/${key}.jpg` })),
  submitPlacePhotos: vi.fn(async () => ({ data: { id: 'photo-sub-1' } })),
  listMyPlacePhotos: vi.fn(async () => null),
}));

vi.mock('../store.js', () => store);
vi.mock('../AuthContext.jsx', () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock('../catalogue.js', () => ({ fetchCatalogue: vi.fn(async () => []) }));
vi.mock('../staticMap.js', () => ({ placeImage: () => null, mapboxToken: () => 'pk.test' }));

import PlaceDetail from './PlaceDetail.jsx';

const PLACE = {
  id: 'balingasay-river',
  name: 'Balingasay River',
  town: 'Bolinao',
  lng: 119.9,
  lat: 16.3,
  photos: [],
  photo: null,
  categories: ['Nature'],
  reviews: [],
};

function mount({ place = PLACE, user = { id: 'u1' } } = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const props = {
    place, user, coords: { lng: 120, lat: 16 }, hasFix: true,
    pop: vi.fn(), showToast: vi.fn(), openDirections: vi.fn(),
  };
  React.act(() => root.render(<PlaceDetail {...props} />));
  const find = sel => container.querySelector(sel);
  const click = async el => {
    await React.act(async () => {
      el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
  };
  return {
    container, props, find, click,
    text: () => container.textContent,
    async unmount() { await React.act(async () => root.unmount()); container.remove(); },
  };
}

async function pickFiles(h, files) {
  const input = h.find('[data-testid="place-photo-input"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await React.act(async () => {
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}

const photo = (name = 'river.jpg', type = 'image/jpeg', size = 2048) =>
  new window.File([new Uint8Array(Math.min(size, 8))], name, { type });

beforeEach(() => {
  document.body.innerHTML = '';
  auth.user = { id: 'u1' };
  store.uploadPlacePhoto.mockReset().mockImplementation(async (user, key) => ({ path: `u1/${key}.jpg` }));
  store.submitPlacePhotos.mockReset().mockResolvedValue({ data: { id: 'photo-sub-1' } });
  store.listMyPlacePhotos.mockReset().mockResolvedValue(null);
  store.listFavorites.mockResolvedValue({ data: [] });
  store.listPlaceReviews.mockResolvedValue([]);
});

describe('add photos affordance', () => {
  it('shows Add photos on a place with no photo', async () => {
    const h = mount();
    expect(h.find('[data-testid="add-photos-btn"]')).not.toBeNull();
    await h.unmount();
  });

  it('hides it once the place has a photo', async () => {
    const withPhoto = mount({ place: { ...PLACE, photo: 'https://example.com/river.jpg' } });
    expect(withPhoto.find('[data-testid="add-photos-btn"]')).toBeNull();
    await withPhoto.unmount();

    const withPhotos = mount({ place: { ...PLACE, photos: ['https://example.com/river.jpg'] } });
    expect(withPhotos.find('[data-testid="add-photos-btn"]')).toBeNull();
    await withPhotos.unmount();
  });

  it('asks a signed-out traveller to sign in instead of opening the picker', async () => {
    auth.user = null;
    const h = mount({ user: null });
    await h.click(h.find('[data-testid="add-photos-btn"]'));
    expect(h.find('[data-testid="add-photos-sheet"]')).toBeNull();
    expect(h.props.showToast).toHaveBeenCalledWith('Sign in to add photos', 'error');
    await h.unmount();
  });
});

describe('add photos sheet', () => {
  it('accepts up to three photos and sends them for review', async () => {
    const h = mount();
    await h.click(h.find('[data-testid="add-photos-btn"]'));
    expect(h.find('[data-testid="add-photos-sheet"]')).not.toBeNull();

    await pickFiles(h, [photo('one.jpg'), photo('two.png', 'image/png')]);
    expect(h.text()).toContain('2 / 3');

    await h.click(h.find('[data-testid="submit-photos"]'));

    expect(store.uploadPlacePhoto).toHaveBeenCalledTimes(2);
    const paths = store.submitPlacePhotos.mock.calls[0][2];
    expect(paths).toHaveLength(2);
    expect(paths.every(p => p.startsWith('u1/'))).toBe(true);
    expect(h.props.showToast).toHaveBeenCalledWith('Thanks! Your 2 photos are pending review.');
    expect(h.find('[data-testid="photos-pending"]').textContent).toContain('2 photos · pending review');
    expect(h.find('[data-testid="add-photos-btn"]')).toBeNull();
    await h.unmount();
  });

  it('refuses a wrong file type and keeps the sheet open', async () => {
    const h = mount();
    await h.click(h.find('[data-testid="add-photos-btn"]'));
    await pickFiles(h, [photo('anim.gif', 'image/gif')]);
    expect(h.text()).toContain('JPEG, PNG, or WebP');
    expect(h.find('[data-testid="submit-photos"]').disabled).toBe(true);
    await h.unmount();
  });

  it('keeps the sheet open and says why when the upload fails', async () => {
    store.uploadPlacePhoto.mockResolvedValue({ error: 'Storage unavailable' });
    const h = mount();
    await h.click(h.find('[data-testid="add-photos-btn"]'));
    await pickFiles(h, [photo()]);
    await h.click(h.find('[data-testid="submit-photos"]'));

    expect(store.submitPlacePhotos).not.toHaveBeenCalled();
    expect(h.text()).toContain('Storage unavailable');
    expect(h.find('[data-testid="add-photos-sheet"]')).not.toBeNull();
    await h.unmount();
  });

  it('restores the pending pill for a traveller who already sent photos', async () => {
    store.listMyPlacePhotos.mockResolvedValue({
      id: 'photo-sub-1', status: 'pending', paths: ['u1/a.jpg', 'u1/b.jpg'],
    });
    const h = mount();
    await React.act(async () => {});
    expect(h.find('[data-testid="photos-pending"]').textContent).toContain('2 photos · pending review');
    expect(h.find('[data-testid="add-photos-btn"]')).toBeNull();
    await h.unmount();
  });
});

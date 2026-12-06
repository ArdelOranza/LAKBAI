// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';

vi.mock('../store.js', () => ({
  saveFavorite: vi.fn(async () => ({})),
  removeFavorite: vi.fn(async () => ({})),
  listFavorites: vi.fn(async () => ({ data: [] })),
  listPlaceReviews: vi.fn(async () => []),
  postReview: vi.fn(async () => ({})),
  uploadPlacePhoto: vi.fn(async () => ({ path: 'u1/p.jpg' })),
  submitPlacePhotos: vi.fn(async () => ({ data: { id: 'ps1' } })),
  listMyPlacePhotos: vi.fn(async () => null),
}));
vi.mock('../AuthContext.jsx', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

import PlaceDetail from './PlaceDetail.jsx';

const PLACE = {
  id: 'p1', name: 'Test Beach', lng: 120.1, lat: 16.1, photo: null,
  categories: ['Beach'], sources: [
    'javascript:alert(1)',
    'https://www.gov.ph/source-doc',
  ],
  reviews: [],
};

function render(place = PLACE){
  return renderToString(
    <PlaceDetail place={place} coords={{ lng: 120, lat: 16 }} push={() => {}} pop={() => {}} showToast={() => {}} setTab={() => {}} user={{ id: 'u1' }}/>
  );
}

beforeEach(() => {
  vi.stubGlobal('open', vi.fn(() => ({})));
});

describe('PlaceDetail source links', () => {
  it('never renders a javascript: href, and self-hosted sources keep their link', () => {
    const html = render();
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('href="https://www.gov.ph/source-doc"');
    // tabnabbing: popups never hand their opener to the destination
    expect(html).toMatch(/rel="[^"]*noopener/);
  });

  it('renders the unsafe source as inert text instead of a link', () => {
    const html = render();
    expect(html).not.toContain('<a href="javascript');
    // the address stays visible for transparency, just never clickable
    expect(html).toContain('data-testid="source-inert"');
    expect(html).toContain('javascript:alert(1)');
  });
});

describe('PlaceDetail visitor reviews', () => {
  it('shows scraped reviews labelled by source, apart from traveller reviews', () => {
    const html = render({
      ...PLACE,
      visitorReviews: [
        { text: 'Bangus sisig is a must try.', source: 'Google Maps', date: '2024-07-22' },
        { text: 'Fresh seafood and fast service.', source: 'Artur P, Google Review via Wanderlog', date: '' },
      ],
    });
    expect(html).toContain('What visitors say');
    expect(html).toContain('Bangus sisig is a must try.');
    expect(html).toContain('Google Maps');
    expect(html).toContain('Artur P, Google Review via Wanderlog');
    expect(html).toContain('Jul 22, 2024');
    expect(html).toContain('Collected from');
    expect(html).toContain('data-testid="visitor-review"');
  });

  it('omits the section entirely when a place has no visitor reviews', () => {
    expect(render(PLACE)).not.toContain('What visitors say');
  });

  it('wraps an unbroken review instead of letting it run past the card edge', () => {
    const long = 'sad' + 'd'.repeat(180);
    const html = render({ ...PLACE, visitorReviews: [{ text: long, source: 'Google Maps' }] });
    expect(html).toContain(long);
    expect(html).toContain('overflow-wrap:anywhere');
  });
});

describe('PlaceDetail traveller review wrapping', () => {
  it('wraps a traveller review with a long unbroken string', async () => {
    const long = 'sad' + 'd'.repeat(180);
    const store = await import('../store.js');
    store.listPlaceReviews.mockResolvedValueOnce([
      { id: 'r1', score: 5, text: long, created_at: '2026-12-06T00:00:00Z' },
    ]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await React.act(async () => {
      root.render(
        <PlaceDetail place={PLACE} coords={{ lng: 120, lat: 16 }} push={() => {}} pop={() => {}} showToast={() => {}} setTab={() => {}} user={{ id: 'u1' }}/>
      );
    });
    const p = Array.from(container.querySelectorAll('p')).find(el => el.textContent === long);
    expect(p, 'review paragraph rendered').toBeTruthy();
    expect(p.style.overflowWrap).toBe('anywhere');
    await React.act(async () => root.unmount());
    container.remove();
  });
});

describe('PlaceDetail review box', () => {
  it('has no manual resize handle', () => {
    const html = render();
    expect(html).toContain('data-testid="review-text"');
    expect(html).toContain('resize:none');
    expect(html).not.toContain('resize:vertical');
  });

  it('guards the review textarea against any stylesheet re-adding a grip', () => {
    expect(render()).toContain('class="review-input"');
    const css = readFileSync('src/index.css', 'utf8');
    expect(css).toMatch(/\.review-input\{[^}]*resize:none\s*!important/);
  });

  it('grows with the text up to a cap, then scrolls', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await React.act(async () => {
      root.render(
        <PlaceDetail place={PLACE} coords={{ lng: 120, lat: 16 }} push={() => {}} pop={() => {}} showToast={() => {}} setTab={() => {}} user={{ id: 'u1' }}/>
      );
    });
    const box = container.querySelector('[data-testid="review-text"]');
    expect(box.style.resize).toBe('none');

    // A real textarea reports scrollHeight = max(content, current height), so a
    // naive autosizer grows but never shrinks. Model that here.
    let content = 0;
    Object.defineProperty(box, 'scrollHeight', {
      configurable: true,
      get(){
        const fixed = parseInt(box.style.height, 10);
        return Math.max(content, Number.isFinite(fixed) ? fixed : 0);
      },
    });
    const type = async (text, ch) => {
      content = ch;
      const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      await React.act(async () => {
        setValue.call(box, text);
        box.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
    };

    await type('Loved the view', 160);
    expect(box.style.height).toBe('160px');
    expect(box.style.overflowY).toBe('hidden');

    await type('x'.repeat(2000), 900);
    expect(box.style.height).toBe('220px');
    expect(box.style.overflowY).toBe('auto');

    // Clearing shrinks it back to the floor instead of staying tall.
    await type('', 40);
    expect(box.style.height).toBe('96px');
    expect(box.style.overflowY).toBe('hidden');

    await React.act(async () => root.unmount());
    container.remove();
  });
});

describe('PlaceDetail directions', () => {
  it('asks the app for an in-app Mapbox route instead of opening Google Maps', async () => {
    const openDirections = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await React.act(async () => {
      root.render(
        <PlaceDetail place={PLACE} coords={{ lng: 120, lat: 16 }} push={() => {}} pop={() => {}} showToast={() => {}} setTab={() => {}} user={{ id: 'u1' }} openDirections={openDirections}/>
      );
    });
    const btn = container.querySelector('[data-testid="directions-btn"]');
    await React.act(async () => {
      btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    expect(openDirections).toHaveBeenCalledTimes(1);
    expect(openDirections.mock.calls[0][0]).toMatchObject({ id: 'p1', lng: 120.1, lat: 16.1 });
    expect(window.open).not.toHaveBeenCalled();
    await React.act(async () => root.unmount());
    container.remove();
  });
});

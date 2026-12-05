// @vitest-environment happy-dom
// Admin side of traveller photos: a queue of pending submissions with signed
// previews; approve publishes them to the place, reject needs a reason.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

const mocks = vi.hoisted(() => ({
  listPhotoReviews: vi.fn(),
  approvePhotoReview: vi.fn(async () => ({ submission: { id: 'p-1', status: 'approved' } })),
  rejectPhotoReview: vi.fn(async (id, note) => ({ submission: { id, status: 'rejected', review_note: note } })),
  photoReviewPhoto: vi.fn(async (id, i) => ({ url: `https://example.com/signed/${id}-${i}.jpg` })),
}));
vi.mock('./api.js', () => ({ api: mocks }));

import PhotoReviews from './PhotoReviews.jsx';

const PENDING = {
  id: 'p-1',
  place_id: 'balingasay-river',
  place_name: 'Balingasay River',
  town: 'Bolinao',
  paths: ['u1/a.jpg', 'u1/b.png'],
  status: 'pending',
  created_at: '2026-12-05T10:00:00.000Z',
};

function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onCount = vi.fn();
  React.act(() => root.render(<PhotoReviews onCount={onCount} />));
  return {
    container, root, onCount,
    find: sel => container.querySelector(sel),
    text: () => container.textContent,
    async click(el) {
      await React.act(async () => {
        el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
    },
    async unmount() { await React.act(async () => root.unmount()); container.remove(); },
  };
}

beforeEach(() => {
  document.body.innerHTML = '';
  mocks.listPhotoReviews.mockReset().mockResolvedValue({ submissions: [PENDING] });
  mocks.approvePhotoReview.mockClear();
  mocks.rejectPhotoReview.mockClear();
  mocks.photoReviewPhoto.mockClear().mockImplementation(async (id, i) => ({ url: `https://example.com/signed/${id}-${i}.jpg` }));
});

describe('photo review queue', () => {
  it('lists pending traveller photos and reports the badge count', async () => {
    const h = mount();
    await React.act(async () => {});
    expect(h.text()).toContain('Balingasay River');
    expect(h.text()).toContain('2 photos');
    expect(h.onCount).toHaveBeenCalledWith(1);
    await h.unmount();
  });

  it('shows the private previews before approval', async () => {
    const h = mount();
    await React.act(async () => {});
    await h.click(h.find('[data-testid="photo-review-row"]'));
    await React.act(async () => {});
    const imgs = [...h.container.querySelectorAll('[data-testid="photo-review-photo"]')];
    expect(imgs).toHaveLength(2);
    expect(mocks.photoReviewPhoto).toHaveBeenCalledWith('p-1', 0);
    expect(mocks.photoReviewPhoto).toHaveBeenCalledWith('p-1', 1);
    await h.unmount();
  });

  it('approves a submission and says the photos are live', async () => {
    const h = mount();
    await React.act(async () => {});
    await h.click(h.find('[data-testid="photo-review-row"]'));
    await h.click(h.find('[data-testid="photo-review-approve"]'));
    expect(mocks.approvePhotoReview).toHaveBeenCalledWith('p-1');
    expect(h.text()).toMatch(/live/i);
    await h.unmount();
  });

  it('refuses a rejection without a reason, then sends the reason', async () => {
    const h = mount();
    await React.act(async () => {});
    await h.click(h.find('[data-testid="photo-review-row"]'));
    await h.click(h.find('[data-testid="photo-review-reject"]'));
    expect(mocks.rejectPhotoReview).not.toHaveBeenCalled();
    expect(h.text()).toMatch(/why/i);

    const note = h.find('[data-testid="photo-review-note"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(note, 'Not a photo of this place.');
    await React.act(async () => { note.dispatchEvent(new window.Event('input', { bubbles: true })); });
    await h.click(h.find('[data-testid="photo-review-reject"]'));
    expect(mocks.rejectPhotoReview).toHaveBeenCalledWith('p-1', 'Not a photo of this place.');
    await h.unmount();
  });
});

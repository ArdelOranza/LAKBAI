// Rules for the "add photos" affordance. Pure so the screen, the tests and the
// upload helper cannot disagree about which places qualify or what a valid file
// is.
import { describe, it, expect } from 'vitest';
import {
  MAX_PHOTOS, MAX_PHOTO_BYTES, hasPhotos, canAddPhotos, photoError,
  extensionFor, photoStoragePath, pendingText,
} from './placePhotos.js';

const PLACE = { id: 'balingasay-river', name: 'Balingasay River', photos: [] };
const file = (type = 'image/jpeg', size = 1024) => ({ type, size });

describe('which places can take photos', () => {
  it('offers the button only when the place has no photo at all', () => {
    expect(canAddPhotos(PLACE)).toBe(true);
    expect(canAddPhotos({ ...PLACE, photo: 'https://example.com/a.jpg' })).toBe(false);
    expect(canAddPhotos({ ...PLACE, photos: ['https://example.com/a.jpg'] })).toBe(false);
    // Blank strings in a sparse catalogue are not photos.
    expect(canAddPhotos({ ...PLACE, photos: ['', null] })).toBe(true);
  });

  it('never offers it on a community pin, whose photo belongs to its submission row', () => {
    expect(canAddPhotos({ ...PLACE, sourceKind: 'community' })).toBe(false);
    expect(hasPhotos({ ...PLACE, sourceKind: 'community' })).toBe(false);
    expect(canAddPhotos(null)).toBe(false);
  });
});

describe('photo file rules', () => {
  it('accepts the same JPEG/PNG/WebP files as Add a place', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(photoError(file(type))).toBeNull();
    }
  });

  it('rejects other types and files over 5 MB', () => {
    expect(photoError(file('image/gif'))).toMatch(/JPEG, PNG, or WebP/);
    expect(photoError(file('image/jpeg', MAX_PHOTO_BYTES + 1))).toMatch(/under 5 MB/);
    expect(photoError(null)).toMatch(/choose a photo/i);
  });

  it('maps the type to the right extension so the bytes are served honestly', () => {
    expect(extensionFor('image/jpeg')).toBe('jpg');
    expect(extensionFor('image/png')).toBe('png');
    expect(extensionFor('image/webp')).toBe('webp');
    expect(extensionFor('image/gif')).toBe('jpg');
  });

  it('namespaces the object under the traveller and strips unsafe key characters', () => {
    expect(photoStoragePath('u1', 'abc-123', 'image/png')).toBe('u1/abc-123.png');
    expect(photoStoragePath('u1', '../oops key', 'image/jpeg')).toBe('u1/oops-key.jpg');
    expect(MAX_PHOTOS).toBe(3);
  });

  it('words the pending state without claiming the photos are live', () => {
    expect(pendingText(1)).toBe('1 photo · pending review');
    expect(pendingText(3)).toBe('3 photos · pending review');
  });
});

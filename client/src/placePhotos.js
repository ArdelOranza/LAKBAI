// Rules shared by the place detail screen and the upload helper.
//
// A place with no photo gets one clear action; a place that already has one
// never shows it. The file limits match "Add a place" on purpose, so a traveller
// learns one rule, not two.

export const MAX_PHOTOS = 3;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const usable = value => typeof value === 'string' && value.trim() !== '';

/** A real photo on the place, from either catalogue shape. */
export function hasPhotos(place){
  if (!place) return false;
  if (Array.isArray(place.photos) && place.photos.some(usable)) return true;
  return usable(place.photo);
}

/**
 * Community pins keep their photo on the `place_submissions` row, not in the
 * catalogue photo overlay, so the traveller flow does not offer to attach one
 * there. Everything else with no photo qualifies.
 */
export function canAddPhotos(place){
  if (!place) return false;
  if (place.sourceKind === 'community') return false;
  return !hasPhotos(place);
}

/** Why this file cannot be sent, in the traveller's words; null when it can. */
export function photoError(file){
  if (!file) return 'Choose a photo first.';
  if (!PHOTO_TYPES.includes(file.type)) return 'Photo must be a JPEG, PNG, or WebP image.';
  if (Number(file.size) > MAX_PHOTO_BYTES) return 'Photo must be under 5 MB.';
  return null;
}

export function extensionFor(type){
  if (type === 'image/png') return 'png';
  if (type === 'image/webp') return 'webp';
  return 'jpg';
}

/** `<user-id>/<safe-key>.<ext>`: the private bucket path the API validates. */
export function photoStoragePath(userId, key, type){
  const safe = String(key || '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '') || 'photo';
  return `${userId}/${safe}.${extensionFor(type)}`;
}

export function pendingText(count){
  const n = Math.max(0, Number(count) || 0);
  return `${n} ${n === 1 ? 'photo' : 'photos'} · pending review`;
}

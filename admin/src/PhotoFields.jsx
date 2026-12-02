import { useState } from 'react';

export const MAX_PHOTOS = 20;

export function isHttp(v) {
  const s = String(v || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function validatePhotoUrls(list) {
  const cleaned = (list || []).map(s => String(s || '').trim()).filter(Boolean).slice(0, MAX_PHOTOS);
  const bad = cleaned.find(p => !isHttp(p));
  if (bad) {
    throw new Error(`Photo URLs must start with http:// or https:// (invalid: ${bad})`);
  }
  return cleaned;
}

export function PhotoThumb({ url }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <span
        className="photo-thumb photo-thumb-broken"
        data-testid="photo-broken"
        title="Image failed to load. Check the URL or try another direct image link."
        role="img"
        aria-label="Broken image preview"
      >
        Broken
      </span>
    );
  }
  return (
    <img
      className="photo-thumb"
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}

/** Repeatable photo rows: one URL input per photo, live preview, remove/add. */
export function PhotoFields({ photos, onChange }) {
  function update(i, value) {
    onChange(photos.map((p, j) => (j === i ? value : p)));
  }
  function remove(i) {
    onChange(photos.filter((_, j) => j !== i));
  }
  const atLimit = photos.length >= MAX_PHOTOS;
  return (
    <>
      <div className="photo-rows" data-testid="photo-fields">
        {photos.map((url, i) => {
          const trimmed = String(url || '').trim();
          const valid = isHttp(trimmed);
          return (
            <div className="photo-row" key={i}>
              {valid ? (
                <PhotoThumb key={trimmed} url={trimmed} />
              ) : trimmed ? (
                <span
                  className="photo-thumb photo-thumb-broken"
                  data-testid="photo-invalid"
                  title="Photo URL must start with http:// or https://"
                  role="img"
                  aria-label="Invalid photo URL"
                >
                  Invalid
                </span>
              ) : null}
              <input
                className="input"
                aria-label={`Photo URL ${i + 1}`}
                data-testid={`f-photo-${i}`}
                value={url}
                placeholder="https://upload.wikimedia.org/..."
                onChange={e => update(i, e.target.value)}
              />
              <button
                type="button"
                className="btn secondary"
                data-testid={`remove-photo-${i}`}
                aria-label={`Remove photo ${i + 1}`}
                onClick={() => remove(i)}
              >
                Remove
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="btn secondary"
        data-testid="add-photo"
        disabled={atLimit}
        onClick={() => { if (!atLimit) onChange([...photos, '']); }}
      >
        {atLimit ? `Max ${MAX_PHOTOS} photos` : '+ Add photo'}
      </button>
    </>
  );
}
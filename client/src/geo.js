const DEG = Math.PI / 180;

export function haversineKm(lng1, lat1, lng2, lat2){
  const xs = [lng1, lat1, lng2, lat2];
  if (xs.some(v => typeof v !== 'number' || !Number.isFinite(v))) return null;
  const R = 6371;
  const dLat = (lat2 - lat1) * DEG, dLng = (lng2 - lng1) * DEG;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function driveMinutes(km){
  if (typeof km !== 'number' || !Number.isFinite(km)) return null;
  return Math.max(1, Math.round((km / 40) * 60));
}

export function formatDistance(km){
  if (typeof km !== 'number' || !Number.isFinite(km)) return '';
  const m = Math.round(km * 1000);
  return m < 1000 ? m + ' m' : km.toFixed(1) + ' km';
}

/**
 * The "lng,lat" string to send as proximity, or '' when there is no real fix.
 *
 * The app keeps a province-centre fallback in `coords` so the map still has a
 * centre before GPS arrives. That fallback is not the traveler's position, so
 * it must never be sent to the server as proximity — doing so ordered results
 * around the fallback town and made "closest terminal" claim a fake distance.
 * `hasFix === false` is the explicit "no location" signal; an omitted flag is
 * treated as a fix so older callers keep working.
 */
export function proximityOf(coords, hasFix){
  if (!coords || hasFix === false) return '';
  const { lng, lat } = coords;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return '';
  return `${lng},${lat}`;
}

/**
 * Position to show for a new GPS reading.
 *
 * Averaging every fix ever received makes the dot lag behind a moving car and
 * keeps it biased by old, worse readings. Keep the newest fix, blend only
 * lightly to kill jitter, and refuse teleports no vehicle could make when the
 * reading itself is vague.
 */
export function nextFix(prev, fix, now = Date.now()){
  if (!fix || !Number.isFinite(fix.lng) || !Number.isFinite(fix.lat)) return prev || null;
  const accuracy = Number.isFinite(fix.accuracy) ? fix.accuracy : 999;
  // A first reading is better than no location at all: desktop Wi-Fi and indoor
  // cell fixes are routinely 400-5000 m. Once a precise fix exists, a vague
  // reading still may not drag the dot away from it, and an even coarser
  // reading may not degrade an existing coarse fix.
  if (accuracy > 300 && prev && (prev.accuracy <= 300 || accuracy > prev.accuracy)) return prev;
  if (!prev) return { lng: fix.lng, lat: fix.lat, accuracy, at: now };
  // When a precise fix replaces a coarse fix, snap straight to it (w = 1).
  if (accuracy <= 300 && prev.accuracy > 300) {
    return { lng: fix.lng, lat: fix.lat, accuracy, at: now };
  }

  const km = haversineKm(prev.lng, prev.lat, fix.lng, fix.lat) ?? 0;
  const since = Number.isFinite(Number(prev.at)) ? now - Number(prev.at) : 0;
  const seconds = Math.max(1, since / 1000);
  const kmh = km / (seconds / 3600);
  // 200 km/h is far beyond Pangasinan driving: that reading is a bad jump.
  if (kmh > 200 && accuracy > 30) return prev;

  const w = accuracy <= 25 ? 0.8 : accuracy <= 60 ? 0.6 : 0.4;
  return {
    lng: prev.lng + (fix.lng - prev.lng) * w,
    lat: prev.lat + (fix.lat - prev.lat) * w,
    accuracy,
    at: now,
  };
}

// Low-precision NOAA solar position (good to ~±2 min at this latitude).
export function sunsetUTC(lng, lat, date){
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const day = Math.floor((date.getTime() - start) / 86400000);
  const g = 2 * Math.PI / 365 * (day - 1 + 0.5);
  const decl =
    0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g)
    - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g)
    - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g); // radians
  const latR = lat * DEG;
  const cosHA = (Math.cos(90.833 * DEG) - Math.sin(latR) * Math.sin(decl)) / (Math.cos(latR) * Math.cos(decl));
  const ha = Math.acos(Math.max(-1, Math.min(1, cosHA))) / DEG; // degrees
  const noon = 720 - 4 * lng; // solar noon, minutes UTC
  return ((noon + 4 * ha) + 1440) % 1440;
}

export function formatClock(utcMinutes, lng = 0){
  const ms = Date.UTC(2000, 0, 1, Math.floor(utcMinutes / 60), Math.round(utcMinutes % 60));
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function timeHint(category, sunsetStr){
  const c = String(category || '');
  if (/beach|coastal|island/i.test(c)) return 'Optimal sunset: ' + sunsetStr;
  if (/food|dining|restaurant|cafe|grill/i.test(c)) return 'Ideal dinner: 6:30 PM';
  return '';
}

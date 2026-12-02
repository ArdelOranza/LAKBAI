import { useEffect, useMemo, useRef, useState } from 'react';
import { api, clearToken, getToken, onUnauthorized, setToken } from './api.js';

const EMPTY = { name: '', town: '', district: '1', categories: 'Beach, Nature', blurb: '', lng: '', lat: '', photos: [] };
const MAX_PHOTOS = 20;

function toForm(spot) {
  if (!spot) return { ...EMPTY, photos: [] };
  return {
    name: spot.name || '',
    town: spot.town || '',
    district: String(spot.district || '1'),
    categories: (spot.categories || []).join(', '),
    blurb: spot.blurb || '',
    lng: spot.lng == null ? '' : String(spot.lng),
    lat: spot.lat == null ? '' : String(spot.lat),
    photos: (spot.photos || []).slice(),
  };
}

function isHttp(v) {
  const s = String(v || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function validatePhotoUrls(list) {
  const cleaned = (list || []).map(s => String(s || '').trim()).filter(Boolean).slice(0, MAX_PHOTOS);
  const bad = cleaned.find(p => !isHttp(p));
  if (bad) {
    throw new Error(`Photo URLs must start with http:// or https:// (invalid: ${bad})`);
  }
  return cleaned;
}

function formatKind(kind) {
  const k = String(kind || '').trim().toLowerCase();
  if (!k) return '';
  if (k === 'restaurants' || k === 'restaurant') return 'Restaurant';
  if (k === 'spots' || k === 'spot') return 'Tourist spot';
  if (k === 'attractions' || k === 'attraction') return 'Attraction';
  return k.charAt(0).toUpperCase() + k.slice(1);
}

// --- reviewing a community submission -------------------------------------
const NOTE_MIN = 5;
const NOTE_MAX = 200;
const SAME_PIN_M = 50;
const CHECK_M = 120;
const AREA_M = 400;
const STATUS_LABEL = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };

const DUP_STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'at', 'in', 'on', 'de', 'del', 'la', 'las', 'los', 'el',
  'san', 'santa', 'santo', 'sta', 'sto', 'st', 'mt', 'mount', 'brgy', 'barangay',
  'city', 'town', 'pangasinan', 'new', 'old', 'grand', 'casa', 'villa', 'cafe',
  'coffee', 'grill', 'kitchen', 'restaurant', 'resto', 'hotel', 'resort', 'inn',
  'beach', 'park', 'plaza', 'church', 'parish', 'shrine', 'falls', 'island', 'bay',
]);

/** Straight-line metres between two pins (haversine; the admin has no geo module). */
function metresBetween(aLng, aLat, bLng, bLat){
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLng = (bLng - aLng) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const nameWords = name => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function significantWords(name, town) {
  const townWords = new Set(nameWords(town).split(' ').filter(Boolean));
  return nameWords(name)
    .split(' ')
    .filter(w => w.length >= 3 && !DUP_STOP_WORDS.has(w) && !townWords.has(w));
}

/** Could these names be the same place? One contains the other, or they lead with the same non-generic word. */
function namesAlike(a, b, aTown = '', bTown = ''){
  const na = nameWords(a), nb = nameWords(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  const wa = significantWords(a, aTown);
  const wb = significantWords(b, bTown);
  if (!wa.length || !wb.length) return false;
  return wa[0] === wb[0];
}

/**
 * Would approving this submission put a second pin on a place that is already
 * there?
 *
 * - on the same spot (50 m) with an alike name: a duplicate, approval blocked;
 * - within 120 m: ask the admin to look;
 * - within 400 m: only a note about what else is nearby.
 * The catalogue has mall tenants on one coordinate, so distance alone never
 * decides: a name signal is required before calling two pins the same place.
 */
function duplicateGuard(submission, spots, places){
  if (!submission) return null;
  if (submission.lng == null || submission.lng === '' || submission.lat == null || submission.lat === '') return null;
  const lng = Number(submission.lng), lat = Number(submission.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  let best = null;
  let bestDup = null;
  const candidates = [...(spots || []), ...(places || [])];
  for (const spot of candidates){
    if (spot.lng == null || spot.lng === '' || spot.lat == null || spot.lat === '') continue;
    const sLng = Number(spot.lng), sLat = Number(spot.lat);
    if (!Number.isFinite(sLng) || !Number.isFinite(sLat)) continue;
    const metres = metresBetween(lng, lat, sLng, sLat);
    if (metres <= SAME_PIN_M && namesAlike(submission.name, spot.name, submission.town, spot.town)) {
      if (!bestDup || metres < bestDup.metres) bestDup = { spot, metres, alike: true };
    }
    if (!best || metres < best.metres) {
      best = { spot, metres, alike: namesAlike(submission.name, spot.name, submission.town, spot.town) };
    }
  }
  if (bestDup) return { ...bestDup, level: 'duplicate' };
  if (!best || best.metres > AREA_M) return null;
  if (best.metres <= CHECK_M) return { ...best, level: 'check' };
  return { ...best, level: 'near' };
}

const fmtMetres = m => (m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(1) + ' km');
const fmtDate = stamp => {
  const d = new Date(stamp);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString();
};

function hasValidCoords(item) {
  if (!item || item.lng == null || item.lng === '' || item.lat == null || item.lat === '') return false;
  return Number.isFinite(Number(item.lng)) && Number.isFinite(Number(item.lat));
}

/** Public web search for one catalogue row, opened in a new browser tab. */
function webSearchUrl(place){
  const name = String(place?.name || '').trim();
  const town = String(place?.town || '').trim();
  const words = [name, town, 'Pangasinan'].filter((v, i, a) => v && a.indexOf(v) === i);
  return 'https://www.google.com/search?q=' + encodeURIComponent(words.join(' '));
}

/** Magnifier + outward arrow: "look this place up on the internet". */
function WebSearchIcon(){
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="10.5" cy="10.5" r="6.5"/>
      <path d="m15.5 15.5 5 5"/>
      <path d="M18 9V6h-3"/>
      <path d="M21 3l-6 6"/>
    </svg>
  );
}

function PhotoThumb({ url }) {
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

/** Repeatable photo rows: one URL input per photo, live preview, remove/add.
 *  Replaces the old "one URL per line" textarea so multiple photos are edited
 *  as separate fields. */
function PhotoFields({ photos, onChange }) {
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
                placeholder="https://upload.wikimedia.org/…"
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

export default function App() {
  const [token, setTokenState] = useState(getToken());
  const [spots, setSpots] = useState([]);
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [isNew, setIsNew] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [mode, setMode] = useState('spots');
  const [places, setPlaces] = useState([]);
  const [placesLoaded, setPlacesLoaded] = useState(false);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placeId, setPlaceId] = useState(null);
  const [placePhotos, setPlacePhotos] = useState([]);
  // Community submissions queue.
  const [subs, setSubs] = useState([]);
  const [subsLoaded, setSubsLoaded] = useState(false);
  const [subStatus, setSubStatus] = useState('pending');
  const [subId, setSubId] = useState(null);
  const [subNote, setSubNote] = useState('');
  const [subPhoto, setSubPhoto] = useState(null);
  const [subPhotoLoading, setSubPhotoLoading] = useState(false);
  const [subBusy, setSubBusy] = useState(false);
  const [noteError, setNoteError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingCount, setPendingCount] = useState(0);

  // Active selection refs and monotonic request IDs to guard against async races.
  const selectedSpotKeyRef = useRef(null);
  const selectedPlaceIdRef = useRef(null);
  const selectedSubIdRef = useRef(null);
  const subPhotoReqRef = useRef(0);
  const subListReqRef = useRef(0);
  const findPhotoReqRef = useRef(0);
  const saveSpotReqRef = useRef(0);
  const savePlaceReqRef = useRef(0);
  const placesReqRef = useRef(0);

  const selected = spots.find(s => s.id === selectedId) || null;
  const selectedPlace = places.find(p => p.id === placeId) || null;
  const selectedSub = subs.find(s => s.id === subId) || null;
  const dup = useMemo(() => duplicateGuard(selectedSub, spots, places), [selectedSub, spots, places]);
  const rows = mode === 'spots' ? spots : mode === 'restos' ? places : subs;
  const hasMixedPlaceKinds = useMemo(
    () => places.some(p => p.kind && String(p.kind).toLowerCase() !== 'restaurants'),
    [places],
  );

  const stats = useMemo(() => ({
    total: rows.length,
    withPhotos: rows.filter(s => (s.photos || []).length).length,
    missing: rows.filter(s => !(s.photos || []).length).length,
  }), [rows]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter(s => {
      if (onlyMissing && (s.photos || []).length) return false;
      if (!term) return true;
      return [s.name, s.town, s.address, s.district, s.kind, ...(s.categories || [])].join(' ').toLowerCase().includes(term);
    }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }, [rows, q, onlyMissing]);

  function resetAuthAndData(message = '') {
    clearToken();
    setTokenState('');
    setAuthed(false);
    setSpots([]);
    setPlaces([]);
    setPlacesLoaded(false);
    setPlacesLoading(false);
    setSubs([]);
    setSubsLoaded(false);
    setPendingCount(0);
    selectedSpotKeyRef.current = null;
    selectedPlaceIdRef.current = null;
    selectedSubIdRef.current = null;
    subPhotoReqRef.current += 1;
    subListReqRef.current += 1;
    findPhotoReqRef.current += 1;
    saveSpotReqRef.current += 1;
    savePlaceReqRef.current += 1;
    placesReqRef.current += 1;
    setSelectedId(null);
    setIsNew(false);
    setForm({ ...EMPTY, photos: [] });
    setPlaceId(null);
    setPlacePhotos([]);
    setSubId(null);
    setSubNote('');
    setSubPhoto(null);
    setSubPhotoLoading(false);
    setNoteError('');
    setNotice('');
    setBusy(false);
    setPhotoBusy(false);
    setSubBusy(false);
    setErr(message);
  }

  function signOut() {
    resetAuthAndData('');
  }

  useEffect(() => {
    if (typeof onUnauthorized !== 'function') return undefined;
    return onUnauthorized(() => {
      resetAuthAndData('Unauthorized. Please sign in again.');
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function load() {
    setErr('');
    try {
      const { spots: list } = await api.list();
      const nextSpots = list || [];
      setSpots(nextSpots);
      setAuthed(true);
      const activeKey = selectedSpotKeyRef.current;
      if (activeKey && activeKey !== '__new__') {
        const fresh = nextSpots.find(s => s.id === activeKey);
        if (fresh) {
          setForm(toForm(fresh));
        } else {
          selectedSpotKeyRef.current = null;
          setSelectedId(null);
          setForm({ ...EMPTY, photos: [] });
        }
      }
      await loadPendingCount();
      return true;
    } catch (e) {
      if (e?.status === 401) {
        resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
      } else {
        setAuthed(false);
        setErr(e.message || 'Could not load spots');
      }
      return false;
    }
  }

  /** The badge on the Submissions tab; a queue that is not configured stays 0. */
  async function loadPendingCount(){
    try {
      const { submissions } = await api.listSubmissions('pending');
      setPendingCount((submissions || []).length);
    } catch (e) {
      if (e?.status === 401) resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
    }
  }

  useEffect(() => {
    if (getToken()) load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function loadPlaces() {
    const reqId = ++placesReqRef.current;
    setErr('');
    setPlacesLoading(true);
    try {
      const { places: list } = await api.places();
      if (placesReqRef.current !== reqId) return;
      const nextPlaces = list || [];
      setPlaces(nextPlaces);
      setPlacesLoaded(true);
      const activePlaceId = selectedPlaceIdRef.current;
      if (activePlaceId != null) {
        const fresh = nextPlaces.find(p => String(p.id) === String(activePlaceId));
        if (fresh) {
          setPlacePhotos((fresh.photos || []).slice());
        } else {
          selectedPlaceIdRef.current = null;
          setPlaceId(null);
          setPlacePhotos([]);
        }
      }
    } catch (e) {
      if (e?.status === 401) {
        resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
        return;
      }
      if (placesReqRef.current === reqId) setErr(e.message || 'Could not load restaurants');
    } finally {
      if (placesReqRef.current === reqId) setPlacesLoading(false);
    }
  }

  async function saveToken(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const t = token.trim();
    setToken(t);
    setTokenState(t);
    if (!t) {
      resetAuthAndData('');
      return;
    }
    const ok = await load();
    if (!ok) return;
    if (mode === 'restos') loadPlaces();
    else if (mode === 'subs') loadSubs(subStatus);
  }

  function showSpots() {
    setMode('spots');
    setErr('');
    setNotice('');
  }

  function showRestos() {
    setMode('restos');
    setErr('');
    setNotice('');
    if (!placesLoaded && !placesLoading) loadPlaces();
  }

  function showSubs(){
    setMode('subs');
    selectedSubIdRef.current = null;
    subPhotoReqRef.current += 1;
    setSubId(null);
    setSubPhoto(null);
    setSubPhotoLoading(false);
    setSubNote('');
    setNoteError('');
    setErr('');
    setNotice('');
    loadSubs(subStatus);
  }

  async function loadSubs(status = subStatus){
    const reqId = ++subListReqRef.current;
    setErr('');
    setSubBusy(true);
    try {
      const { submissions } = await api.listSubmissions(status);
      if (subListReqRef.current !== reqId) return;
      setSubs(submissions || []);
      setSubsLoaded(true);
      if (status === 'pending') setPendingCount((submissions || []).length);
    } catch (e) {
      if (e?.status === 401) {
        resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
        return;
      }
      if (subListReqRef.current === reqId) setErr(e.message || 'Could not load submissions');
    } finally {
      if (subListReqRef.current === reqId) setSubBusy(false);
    }
  }

  function selectSub(sub){
    selectedSubIdRef.current = sub.id;
    const reqId = ++subPhotoReqRef.current;
    setSubId(sub.id);
    setSubNote('');
    setNoteError('');
    setErr('');
    setNotice('');
    setSubPhoto(null);
    if (sub.status === 'approved' && sub.photo) {
      setSubPhoto(sub.photo);
      setSubPhotoLoading(false);
      return;
    }
    if (sub.photo_path){
      setSubPhotoLoading(true);
      api.submissionPhoto(sub.id)
        .then(r => {
          if (subPhotoReqRef.current === reqId && selectedSubIdRef.current === sub.id) {
            setSubPhoto(r.url || null);
            setSubPhotoLoading(false);
          }
        })
        .catch(e => {
          if (e?.status === 401) {
            resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
            return;
          }
          if (subPhotoReqRef.current === reqId && selectedSubIdRef.current === sub.id) {
            setSubPhoto(null);
            setSubPhotoLoading(false);
          }
        });
    } else {
      setSubPhotoLoading(false);
    }
  }

  async function approveSub(){
    const sub = selectedSub;
    if (!sub || dup?.level === 'duplicate') return;
    setErr('');
    setNotice('');
    setSubBusy(true);
    try {
      await api.approveSubmission(sub.id);
      setNotice(`Approved "${sub.name}". It is a pin on the map now.`);
      selectedSubIdRef.current = null;
      subPhotoReqRef.current += 1;
      setSubId(null);
      setSubPhoto(null);
      setSubPhotoLoading(false);
      setSubNote('');
      setNoteError('');
      await loadSubs(subStatus);
    } catch (e) {
      if (e?.status === 401) resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
      else setErr(e.message);
    } finally {
      setSubBusy(false);
    }
  }

  async function rejectSub(){
    const sub = selectedSub;
    if (!sub) return;
    const note = subNote.trim();
    if (note.length < NOTE_MIN || note.length > NOTE_MAX){
      setNoteError(`Write ${NOTE_MIN}-${NOTE_MAX} characters so the traveller knows why.`);
      return;
    }
    setNoteError('');
    setErr('');
    setNotice('');
    setSubBusy(true);
    try {
      await api.rejectSubmission(sub.id, note);
      setNotice(`Rejected "${sub.name}". The traveller will see your reason.`);
      selectedSubIdRef.current = null;
      subPhotoReqRef.current += 1;
      setSubId(null);
      setSubPhoto(null);
      setSubPhotoLoading(false);
      setSubNote('');
      await loadSubs(subStatus);
    } catch (e) {
      if (e?.status === 401) resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
      else setErr(e.message);
    } finally {
      setSubBusy(false);
    }
  }

  function edit(spot) {
    selectedSpotKeyRef.current = spot.id;
    findPhotoReqRef.current += 1;
    setSelectedId(spot.id);
    setIsNew(false);
    setForm(toForm(spot));
    setErr('');
    setNotice('');
    setPhotoBusy(false);
  }

  function createNew() {
    selectedSpotKeyRef.current = '__new__';
    findPhotoReqRef.current += 1;
    setSelectedId(null);
    setIsNew(true);
    setForm({ ...EMPTY, photos: [] });
    setErr('');
    setNotice('');
    setPhotoBusy(false);
  }

  function set(k, v) { setForm(f => ({ ...f, [k]: v })); }

  function buildPayload() {
    const lngStr = String(form.lng ?? '').trim();
    const latStr = String(form.lat ?? '').trim();
    const lng = lngStr === '' ? null : Number(lngStr);
    const lat = latStr === '' ? null : Number(latStr);
    if (lngStr !== '' && !Number.isFinite(lng)) {
      throw new Error('Longitude must be a valid number.');
    }
    if (latStr !== '' && !Number.isFinite(lat)) {
      throw new Error('Latitude must be a valid number.');
    }
    return {
      name: form.name.trim(),
      town: form.town.trim(),
      district: form.district,
      categories: form.categories.split(',').map(s => s.trim()).filter(Boolean),
      blurb: form.blurb.trim(),
      lng,
      lat,
      photos: validatePhotoUrls(form.photos),
    };
  }

  async function save() {
    if (busy) return;
    const targetKey = selectedSpotKeyRef.current;
    const creating = isNew;
    const targetId = selectedId;
    const reqId = ++saveSpotReqRef.current;
    setErr('');
    setNotice('');
    let payload;
    try {
      payload = buildPayload();
    } catch (e) {
      setErr(e.message);
      return;
    }
    setBusy(true);
    try {
      if (creating) {
        const { spot } = await api.create(payload);
        const savedSpot = {
          ...payload,
          ...(spot || {}),
          photos: Array.isArray(spot?.photos) ? spot.photos : payload.photos,
        };
        setSpots(s => [...s, savedSpot]);
        if (saveSpotReqRef.current === reqId) {
          if (selectedSpotKeyRef.current === targetKey) {
            selectedSpotKeyRef.current = savedSpot.id;
            setSelectedId(savedSpot.id);
            setIsNew(false);
            setForm(toForm(savedSpot));
          }
          setNotice(`Saved "${savedSpot.name}".`);
        }
      } else {
        const { spot } = await api.update(targetId, payload);
        const savedSpot = {
          ...payload,
          ...(spot || {}),
          id: (spot && spot.id) || targetId,
          photos: Array.isArray(spot?.photos) ? spot.photos : payload.photos,
        };
        setSpots(s => s.map(x => (x.id === savedSpot.id ? savedSpot : x)));
        if (saveSpotReqRef.current === reqId) {
          if (selectedSpotKeyRef.current === targetKey) {
            setForm(toForm(savedSpot));
          }
          setNotice(`Saved "${savedSpot.name}".`);
        }
      }
    } catch (e) {
      if (e?.status === 401) {
        resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
        return;
      }
      if (saveSpotReqRef.current === reqId) setErr(e.message || 'Could not save changes.');
    } finally {
      if (saveSpotReqRef.current === reqId) setBusy(false);
    }
  }

  async function remove() {
    const target = selected;
    if (!target || busy || !confirm(`Delete "${target.name}" from the catalogue?`)) return;
    const targetId = target.id;
    setErr('');
    setNotice('');
    setBusy(true);
    try {
      await api.remove(targetId);
      setSpots(s => s.filter(x => x.id !== targetId));
      if (selectedSpotKeyRef.current === targetId) {
        selectedSpotKeyRef.current = null;
        setSelectedId(null);
        setIsNew(false);
        setForm({ ...EMPTY, photos: [] });
      }
      setNotice(`Deleted "${target.name}".`);
    } catch (e) {
      if (e?.status === 401) resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
      else setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function findRealPhoto() {
    const targetKey = selectedSpotKeyRef.current;
    const reqId = ++findPhotoReqRef.current;
    setErr('');
    setNotice('');
    setPhotoBusy(true);
    try {
      const lngStr = String(form.lng ?? '').trim();
      const latStr = String(form.lat ?? '').trim();
      const lngNum = lngStr === '' ? undefined : Number(lngStr);
      const latNum = latStr === '' ? undefined : Number(latStr);
      const { photo } = await api.findPhoto({
        name: form.name,
        town: form.town,
        lng: Number.isFinite(lngNum) ? lngNum : undefined,
        lat: Number.isFinite(latNum) ? latNum : undefined,
      });
      if (findPhotoReqRef.current !== reqId || selectedSpotKeyRef.current !== targetKey) return;
      if (photo?.src) {
        let added = false;
        let atLimit = false;
        setForm(f => {
          if (f.photos.includes(photo.src)) return f;
          if (f.photos.length >= MAX_PHOTOS) {
            atLimit = true;
            return f;
          }
          added = true;
          return { ...f, photos: [...f.photos, photo.src] };
        });
        if (added) setNotice('Added Wikimedia photo. Click "Save changes" to publish.');
        else if (atLimit) setErr(`Maximum of ${MAX_PHOTOS} photos reached.`);
        else setNotice('That Wikimedia photo is already in the list.');
      }
    } catch (e) {
      if (e?.status === 401) {
        resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
        return;
      }
      if (findPhotoReqRef.current === reqId && selectedSpotKeyRef.current === targetKey) setErr(e.message);
    } finally {
      if (findPhotoReqRef.current === reqId) setPhotoBusy(false);
    }
  }

  function editPlace(place) {
    selectedPlaceIdRef.current = place.id;
    setPlaceId(place.id);
    setPlacePhotos((place.photos || []).slice());
    setErr('');
    setNotice('');
  }

  async function savePlacePhotos() {
    const targetId = placeId;
    if (!targetId || busy) return;
    const targetName = selectedPlace?.name || places.find(p => String(p.id) === String(targetId))?.name || 'place';
    const reqId = ++savePlaceReqRef.current;
    setErr('');
    setNotice('');
    let photos;
    try {
      photos = validatePhotoUrls(placePhotos);
    } catch (e) {
      setErr(e.message);
      return;
    }
    setBusy(true);
    try {
      const { place } = await api.setPhotos(targetId, photos);
      const savedId = String(place?.id ?? targetId);
      const savedPhotos = Array.isArray(place?.photos) ? place.photos.slice() : photos;
      setPlaces(list => list.map(p => (String(p.id) === savedId ? { ...p, photos: savedPhotos } : p)));
      if (savePlaceReqRef.current === reqId) {
        if (String(selectedPlaceIdRef.current) === savedId) {
          setPlacePhotos(savedPhotos.slice());
        }
        setNotice(`Saved photos for "${targetName}".`);
      }
    } catch (e) {
      if (e?.status === 401) {
        resetAuthAndData(e.message || 'Unauthorized. Please sign in again.');
        return;
      }
      if (savePlaceReqRef.current === reqId) setErr(e.message || 'Could not save photos.');
    } finally {
      if (savePlaceReqRef.current === reqId) setBusy(false);
    }
  }

  return (
    <div className="admin-shell">
      <div className="admin-top">
        <div className="admin-title">Lakbai Admin</div>
        <div className="admin-sub">Spots, restaurants and real photos. Separate site; the traveller app never links here.</div>
        <div className="stats">
          {mode === 'subs' ? (
            <>
              <span className="stat">Pending <b>{pendingCount}</b></span>
              <span className="stat">{STATUS_LABEL[subStatus]} listed <b>{subs.length}</b></span>
            </>
          ) : (
            <>
              <span className="stat">{mode === 'spots' ? 'Spots' : hasMixedPlaceKinds ? 'Dataset places' : 'Restaurants'} <b>{stats.total}</b></span>
              <span className="stat">With photos <b>{stats.withPhotos}</b></span>
              <span className="stat">Missing photos <b>{stats.missing}</b></span>
            </>
          )}
          <span className={`status ${authed ? 'ok' : 'bad'}`}>{authed ? 'Connected' : 'Not connected'}</span>
        </div>
      </div>

      <div className="auth">
        <form className="auth-row" onSubmit={saveToken}>
          <label htmlFor="token">Password</label>
          <input id="token" type="password" placeholder="Admin password" value={token} onChange={e => setTokenState(e.target.value)} data-testid="token" autoComplete="current-password" />
          <button type="submit" className="btn" data-testid="token-save">Sign in</button>
          {authed && (
            <button type="button" className="btn secondary" onClick={signOut} data-testid="sign-out">Sign out</button>
          )}
        </form>
        <div className="hint">Your password is stored only on the server as a scrypt hash. It is kept in this browser session only.</div>
      </div>

      {err && <p role="alert" data-testid="error" className="error">{err}</p>}
      {notice && <p className="notice" data-testid="notice" role="status">{notice}</p>}

      <div className="admin-bar">
        <div className="seg" role="tablist" aria-label="Catalogue">
          <button className={mode === 'spots' ? 'on' : ''} onClick={showSpots} data-testid="tab-spots">Tourist spots</button>
          <button className={mode === 'restos' ? 'on' : ''} onClick={showRestos} data-testid="tab-restos">Restaurants</button>
          <button className={mode === 'subs' ? 'on' : ''} onClick={showSubs} data-testid="tab-subs">Submissions{pendingCount ? ` (${pendingCount})` : ''}</button>
        </div>
        {mode !== 'subs' && (
          <div className="field">
            <input placeholder={mode === 'spots' ? 'Search spots' : hasMixedPlaceKinds ? 'Search places' : 'Search restaurants'} value={q} onChange={e => setQ(e.target.value)} aria-label="Search" data-testid="search" />
          </div>
        )}
        {mode === 'subs' ? (
          <div className="seg" role="tablist" aria-label="Submission status">
            {['pending', 'approved', 'rejected'].map(st => (
              <button
                key={st}
                className={subStatus === st ? 'on' : ''}
                data-testid={'sub-status-' + st}
                onClick={() => {
                  selectedSubIdRef.current = null;
                  subPhotoReqRef.current += 1;
                  setSubStatus(st);
                  setSubId(null);
                  setSubPhoto(null);
                  setSubPhotoLoading(false);
                  setErr('');
                  setNotice('');
                  loadSubs(st);
                }}
              >
                {STATUS_LABEL[st]}
              </button>
            ))}
          </div>
        ) : (
          <div className="seg" role="tablist" aria-label="Photo filter">
            <button className={!onlyMissing ? 'on' : ''} onClick={() => setOnlyMissing(false)}>All</button>
            <button className={onlyMissing ? 'on' : ''} onClick={() => setOnlyMissing(true)} data-testid="missing-filter">Missing photos</button>
          </div>
        )}
        {mode === 'spots' && <button className="btn" onClick={createNew} data-testid="create">New site</button>}
        <button className="btn secondary" onClick={mode === 'spots' ? load : mode === 'restos' ? loadPlaces : () => loadSubs()} data-testid="refresh">Refresh</button>
      </div>

      {mode === 'subs' && (
        <div className="workspace">
          <div data-testid="sub-list" className="list">
            {subs.map(s => (
              <button
                key={s.id}
                data-testid="sub-row"
                onClick={() => selectSub(s)}
                className={`row ${subId === s.id ? 'on' : ''}`}
                style={{ textAlign: 'left', cursor: 'pointer' }}
              >
                <span className="row-title">{s.name}</span>
                <span className="row-meta">
                  {[s.town, s.barangay, s.email].filter(Boolean).join(' · ')}
                </span>
                <span className={`row-badge ${s.status === 'pending' ? 'miss' : 'ok'}`}>
                  {STATUS_LABEL[s.status] || s.status}{s.created_at ? ' · ' + fmtDate(s.created_at) : ''}
                </span>
              </button>
            ))}
            {!subs.length && (
              <div className="empty">
                {subBusy ? 'Loading submissions...'
                  : subStatus === 'pending' ? 'Nothing waiting for review.'
                  : subStatus === 'approved' ? 'No approved submissions yet.'
                  : 'No rejected submissions yet.'}
              </div>
            )}
          </div>

          <div data-testid="sub-editor" className="editor">
            {!selectedSub ? (
              <div className="empty">
                {subsLoaded ? 'Select a submission on the left to review it.' : 'Open the queue to start reviewing.'}
              </div>
            ) : (
              <>
                <h2>{selectedSub.name}</h2>
                <div className="hint">
                  {[selectedSub.town, selectedSub.barangay, selectedSub.email ? 'submitted by ' + selectedSub.email : '', selectedSub.created_at ? fmtDate(selectedSub.created_at) : ''].filter(Boolean).join(' · ')}
                </div>

                {subPhoto && (
                  <img className="photo-thumb" data-testid="sub-photo" src={subPhoto} alt={`Photo of ${selectedSub.name}`} referrerPolicy="no-referrer" style={{ width: '100%', height: 180, marginTop: 12 }} />
                )}
                {!subPhoto && subPhotoLoading && (
                  <div className="hint" data-testid="sub-photo-loading">Loading photo...</div>
                )}
                {!subPhoto && !subPhotoLoading && selectedSub.photo_path && (
                  <div className="hint">The photo is private until approval; its signed link did not load.</div>
                )}

                <div className="hint" style={{ marginTop: 12 }}>
                  {[
                    (selectedSub.categories || []).join(', '),
                    selectedSub.hours ? 'Hours: ' + selectedSub.hours : '',
                    selectedSub.price ? 'Price: ' + selectedSub.price : '',
                    selectedSub.note ? 'Note: ' + selectedSub.note : '',
                  ].filter(Boolean).join(' · ')}
                </div>
                <div className="hint">
                  Pin: {hasValidCoords(selectedSub) ? `${Number(selectedSub.lng).toFixed(5)}, ${Number(selectedSub.lat).toFixed(5)}` : 'Not set'}
                </div>

                {dup && (
                  <p
                    className={dup.level === 'duplicate' ? 'error' : 'hint'}
                    role={dup.level === 'duplicate' ? 'alert' : undefined}
                    data-testid={dup.level === 'duplicate' ? 'sub-duplicate' : 'sub-nearby'}
                    style={{ marginTop: 12 }}
                  >
                    {dup.level === 'duplicate'
                      ? `Same place as "${dup.spot.name}" (${fmtMetres(dup.metres)} away). Reject this submission instead of approving a second pin.`
                      : dup.level === 'check'
                        ? `"${dup.spot.name}" is ${fmtMetres(dup.metres)} away. Check this is not the same place.`
                        : `Also near "${dup.spot.name}" (${fmtMetres(dup.metres)}).`}
                  </p>
                )}

                {selectedSub.status === 'pending' ? (
                  <>
                    <label className="input-label" htmlFor="sub-note">Reason (only needed to reject)</label>
                    <textarea id="sub-note" className="input" rows={3} data-testid="sub-note" value={subNote} onChange={e => setSubNote(e.target.value)} placeholder="What should the traveller know?" />
                    <div className="hint">{subNote.trim().length}/{NOTE_MAX} characters; a rejection needs {NOTE_MIN}-{NOTE_MAX}.</div>
                    {noteError && <p className="error" role="alert" data-testid="sub-note-error">{noteError}</p>}

                    <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                      <button
                        className="btn"
                        data-testid="sub-approve"
                        onClick={approveSub}
                        disabled={subBusy || dup?.level === 'duplicate'}
                      >
                        {subBusy ? 'Working' : 'Approve and pin'}
                      </button>
                      <button className="btn secondary" data-testid="sub-reject" onClick={rejectSub} disabled={subBusy}>Reject</button>
                    </div>
                  </>
                ) : (
                  <div className="hint" style={{ marginTop: 14 }}>
                    {STATUS_LABEL[selectedSub.status] || selectedSub.status}
                    {selectedSub.reviewed_at ? ' on ' + fmtDate(selectedSub.reviewed_at) : ''}
                    {selectedSub.review_note ? ': ' + selectedSub.review_note : ''}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {mode !== 'subs' && (<div className="workspace">
        <div data-testid="list" className="list">
          {filtered.map(s => (
            <div className="row-wrap" key={s.id}>
              <button
                data-testid="row"
                onClick={() => (mode === 'spots' ? edit(s) : editPlace(s))}
                className={`row ${(mode === 'spots' ? selectedId : placeId) === s.id ? 'on' : ''}`}
                style={{ textAlign: 'left', cursor: 'pointer' }}
              >
                <span className="row-title">{s.name}</span>
                <span className="row-meta">
                  {mode === 'spots'
                    ? `${s.town} · District ${s.district} · ${(s.categories || []).join(', ')}`
                    : [formatKind(s.kind), s.town, s.address].filter(Boolean).join(' · ')}
                </span>
                <span className={`row-badge ${(s.photos || []).length ? 'ok' : 'miss'}`}>
                  {(s.photos || []).length ? `${s.photos.length} photo${s.photos.length === 1 ? '' : 's'}` : 'No photo yet'}
                </span>
              </button>
              <a
                className="row-search"
                data-testid="row-search"
                href={webSearchUrl(s)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Search the web for ${s.name}`}
                title={`Search the web for ${s.name}`}
              >
                <WebSearchIcon/>
              </a>
            </div>
          ))}
          {!filtered.length && (
            <div className="empty">
              {mode === 'spots'
                ? 'No spots match.'
                : placesLoading
                  ? 'Loading restaurants...'
                  : placesLoaded
                    ? (hasMixedPlaceKinds ? 'No places match.' : 'No restaurants match.')
                    : 'Could not load restaurants.'}
            </div>
          )}
        </div>

        <div data-testid="editor" className="editor">
          {mode === 'restos' ? (
            !selectedPlace ? (
              <div className="empty">{hasMixedPlaceKinds ? 'Select a place on the left to add photos.' : 'Select a restaurant on the left to add photos.'}</div>
            ) : (
              <>
                <h2>{selectedPlace.name}</h2>
                <div className="hint">{[formatKind(selectedPlace.kind), selectedPlace.town, selectedPlace.address, 'dataset record (read-only)'].filter(Boolean).join(' · ')}</div>

                <label className="input-label">Photos</label>
                <PhotoFields photos={placePhotos} onChange={setPlacePhotos} />
                <div className="hint">One URL per photo. Previews load live; invalid or blocked images stay blank in the traveller app.</div>

                <div style={{ display: 'flex', gap: 8, marginTop: 18, flexWrap: 'wrap' }}>
                  <button className="btn" onClick={savePlacePhotos} disabled={busy} data-testid="save-photos">{busy ? 'Saving' : 'Save photos'}</button>
                </div>
              </>
            )
          ) : ((!isNew && !selected) ? (
            <div className="empty">Select a spot on the left, or create a new one.</div>
          ) : (
            <>
              <h2>{isNew ? 'New site' : selected.name}</h2>
              <div className="hint">{selectedId || 'new'} · Edits go live to the traveller app immediately.</div>

              <label className="input-label" htmlFor="f-name">Name</label>
              <input id="f-name" className="input" value={form.name} onChange={e => set('name', e.target.value)} data-testid="f-name" />

              <label className="input-label" htmlFor="f-town">Town</label>
              <input id="f-town" className="input" value={form.town} onChange={e => set('town', e.target.value)} data-testid="f-town" />

              <label className="input-label" htmlFor="f-district">District</label>
              <input id="f-district" className="input" value={form.district} onChange={e => set('district', e.target.value)} data-testid="f-district" />

              <label className="input-label" htmlFor="f-categories">Categories</label>
              <input id="f-categories" className="input" value={form.categories} onChange={e => set('categories', e.target.value)} data-testid="f-categories" placeholder="Beach, Nature" />

              <label className="input-label" htmlFor="f-blurb">Blurb</label>
              <textarea id="f-blurb" className="input" rows={3} value={form.blurb} onChange={e => set('blurb', e.target.value)} data-testid="f-blurb" />

              <div className="two">
                <div>
                  <label className="input-label" htmlFor="f-lng">Longitude</label>
                  <input id="f-lng" className="input" value={form.lng} onChange={e => set('lng', e.target.value)} data-testid="f-lng" placeholder="120.23" />
                </div>
                <div>
                  <label className="input-label" htmlFor="f-lat">Latitude</label>
                  <input id="f-lat" className="input" value={form.lat} onChange={e => set('lat', e.target.value)} data-testid="f-lat" placeholder="16.03" />
                </div>
              </div>

              <label className="input-label">Photos</label>
              <PhotoFields photos={form.photos} onChange={v => set('photos', v)} />

              <div style={{ display: 'flex', gap: 8, marginTop: 18, flexWrap: 'wrap' }}>
                <button className="btn" onClick={save} disabled={busy} data-testid="save">{busy ? 'Saving' : 'Save changes'}</button>
                <button className="btn secondary" onClick={findRealPhoto} disabled={photoBusy} data-testid="find-photo">{photoBusy ? 'Searching' : 'Find real photo'}</button>
                {!isNew && <button className="btn danger" onClick={remove} disabled={busy} data-testid="delete">Delete</button>}
              </div>
            </>
          ))}
        </div>
      </div>)}
    </div>
  );
}

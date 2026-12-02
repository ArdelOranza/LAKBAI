import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Search, Mic, Star, MapPin, ChevronRight, X } from 'lucide-react';
import { recommend } from '../api.js';
import { apiUrl } from '../apiBase.js';
import { fetchCatalogue } from '../catalogue.js';
import { readLocalPrefs } from '../prefs.js';
import { sessionGet, sessionSet } from '../sessionCache.js';
import { filterPlaces, feeLabel } from '../filters.js';
import { haversineKm, formatDistance, proximityOf } from '../geo.js';
import { Chip, PhotoPlaceholder } from '../ui.jsx';
import { placeImage, mapboxToken } from '../staticMap.js';
import { discoverPlaces } from '../discover.js';

// Instant local + live server search: filter cached catalogue immediately (<5ms),
// query the fast non-LLM /api/search endpoint (falling back to recommend() only if
// unavailable), and run Mapbox discovery as a non-blocking background merge.
const MAX_SESSION_DISCOVERIES = 50;
const DEBOUNCE_MS = 150;
const MAX_LOCAL_RESULTS = 24;

// Mapbox finds persist for the session so the live map (MapTab) can add their pins.
function rememberDiscoveries(found){
  const raw = sessionGet('lakbai.discovered');
  const prev = Array.isArray(raw) ? raw : [];
  const seen = new Set(prev.filter(Boolean).map(p => p.id));
  const incoming = Array.isArray(found) ? found : [];
  const next = [...prev, ...incoming.filter(p => p && !seen.has(p.id))].slice(-MAX_SESSION_DISCOVERIES);
  sessionSet('lakbai.discovered', next);
  return next;
}
function normName(s){ return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function coordPart(v){
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return '';
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(3) : '';
}
function dedupePlaces(a, b){
  const seen = new Set();
  const out = [];
  for (const p of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]){
    if (!p) continue;
    const coord = coordPart(p.lng) + ',' + coordPart(p.lat);
    const nkey = normName(p.name);
    const key = p.id || (nkey + '|' + coord);
    const nameCoordKey = 'n:' + nkey + '|' + coord;
    if (seen.has(key) || seen.has(nameCoordKey)) continue;
    seen.add(key);
    seen.add(nameCoordKey);
    out.push(p);
  }
  return out;
}

function filterCatalogueLocal(catalogue, query, coords, hasValidCoords){
  if (!Array.isArray(catalogue) || !catalogue.length) return [];
  const qNorm = normName(query);
  if (!qNorm) return [];
  const tokens = qNorm.split(' ').filter(Boolean);
  if (!tokens.length) return [];

  const scored = [];
  for (const p of catalogue){
    if (!p) continue;
    const nameN = normName(p.name);
    const townN = normName(p.town || p.hint || '');
    const addrN = normName(p.address || '');
    const catsN = normName([
      ...(Array.isArray(p.categories) ? p.categories : []),
      ...(Array.isArray(p.tags) ? p.tags : []),
    ].join(' '));
    const descN = normName(p.description || p.blurb || '');
    const hay = `${nameN} ${townN} ${addrN} ${catsN} ${descN}`;

    let matched = true;
    for (const t of tokens){
      if (!hay.includes(t)) { matched = false; break; }
    }
    if (!matched) continue;

    let score = 1;
    if (nameN === qNorm) score = 100;
    else if (nameN.startsWith(qNorm)) score = 70;
    else if (nameN.includes(qNorm)) score = 50;
    else if (catsN.includes(qNorm) || townN.includes(qNorm)) score = 30;
    else if (tokens.every(t => nameN.includes(t))) score = 40;

    const distKm = hasValidCoords && Number.isFinite(Number(p.lng)) && Number.isFinite(Number(p.lat))
      ? haversineKm(coords.lng, coords.lat, Number(p.lng), Number(p.lat))
      : Infinity;
    scored.push({ p, score, distKm, rating: Number(p.rating) || 0 });
  }

  scored.sort((a, b) => (b.score - a.score) || (a.distKm - b.distKm) || (b.rating - a.rating));
  return scored.slice(0, MAX_LOCAL_RESULTS).map(s => s.p);
}

async function fastServerSearch(q, proximity, prefs, signal){
  const params = new URLSearchParams({ q });
  if (proximity) params.set('proximity', proximity);
  try {
    const res = await fetch(apiUrl('/api/search?' + params), { signal });
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (Array.isArray(data?.places)) return data.places;
    }
  } catch (e) {
    if (e?.name === 'AbortError' || signal?.aborted) throw e;
  }
  const rec = await recommend(q, proximity, prefs, signal);
  return Array.isArray(rec?.places) ? rec.places : [];
}

function primaryCategory(place){
  const cats = Array.isArray(place?.categories) ? place.categories : [];
  for (const c of cats){
    const s = String(c || '').trim();
    if (!s) continue;
    return s === s.toLowerCase() ? s[0].toUpperCase() + s.slice(1) : s;
  }
  return '';
}

const KINDS = [['All','all'],['Places','places'],['Food','food'],['Events','events']];

/** Turn verbose taxonomy labels ("Resort, Waterpark & Staycation") into a clean 1-word label. */
function shortCategory(raw){
  const s = String(raw || '').trim();
  if (!s) return '';
  const first = s.split(/[,&/|]/)[0].trim();
  if (!first) return '';
  return first.length > 16 ? first.slice(0, 15).trimEnd() + '…' : first;
}

const PLUS_CODE_RE = /\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{0,3}\b/g;

/** Strip raw Plus Codes and messy punctuation so cards show a readable place address. */
function cleanLocation(p){
  const town = String(p?.town || p?.hint || '').trim();
  const raw = String(p?.address || '')
    .replace(PLUS_CODE_RE, ' ')
    .replace(/(?:^|\s)[/|,;:-]+(?=\s|$)/g, ' ')
    .replace(/^[\s,/|;:-]+|[\s,/|;:-]+$/g, '')
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (raw && raw.length >= 4) {
    if (town && !raw.toLowerCase().includes(town.toLowerCase())) return `${raw}, ${town}`;
    return raw;
  }
  return town ? `${town}, Pangasinan` : 'Pangasinan';
}

/** Compact fee badge ("Free", "₱100", "₱50-₱100") so prices never clip mid-number. */
function compactFee(raw){
  if (raw == null || raw === '') return '';
  const label = feeLabel(raw);
  if (!label) return '';
  if (/^free$/i.test(label) || /\bfree\b/i.test(label)) return 'Free';
  const range = label.match(/(?:₱|PHP|Php|P\s?)\s*([\d,]+)\s*[-–to]+\s*(?:₱|PHP|Php|P\s?)?\s*([\d,]+)/i);
  if (range) return `₱${range[1]}-₱${range[2]}`;
  const single = label.match(/(?:₱|PHP|Php|P\s?)\s*([\d,]+)/i);
  if (single) return `₱${single[1]}`;
  return label.length > 18 ? label.slice(0, 17).trimEnd() + '…' : label;
}

export default function SearchResults({ query, coords, hasFix = true, push, pop, showToast, user }){
  const [text, setText] = useState(query || '');
  const [kind, setKind] = useState('all');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);
  const [listening, setListening] = useState(false);
  const recogRef = useRef(null);
  const catalogueRef = useRef([]);
  const hasValidCoords = Boolean(coords && Number.isFinite(Number(coords.lng)) && Number.isFinite(Number(coords.lat)));
  const coordsBucket = hasValidCoords ? `${Number(coords.lng).toFixed(3)},${Number(coords.lat).toFixed(3)}` : 'none';
  // Dynamic: search as you type (debounced), not just on Enter.
  const [debouncedText, setDebouncedText] = useState(query || '');

  // Preload catalogue once into memory so subsequent keystrokes filter in <5ms.
  useEffect(() => {
    let alive = true;
    fetchCatalogue()
      .then(list => {
        if (alive && Array.isArray(list)) catalogueRef.current = list;
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    setText(query || '');
    setDebouncedText(query || '');
  }, [query]);

  useEffect(() => {
    setKind('all');
  }, [debouncedText]);

  useEffect(() => () => {
    try { recogRef.current?.stop(); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedText(text), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  useEffect(() => {
    let alive = true;
    const q = String(debouncedText || '').trim();
    if (!q) {
      setResults([]);
      setSearchError('');
      setBusy(false);
      return;
    }
    const key = 'lakbai.rec:' + q + '|' + coordsBucket;
    const controller = new AbortController();
    const prox = hasValidCoords ? proximityOf(coords, hasFix) : '';
    const localPlaces = filterCatalogueLocal(catalogueRef.current, q, coords, hasValidCoords);
    let dsPlaces = [];
    let discPlaces = [];
    let recDone = false;
    let discDone = false;
    let recErr = '';

    setSearchError('');
    if (localPlaces.length > 0) {
      setResults(localPlaces);
      setBusy(false);
    } else {
      setResults([]);
      setBusy(true);
    }

    const commit = () => {
      if (!alive) return [];
      const mergedPrimary = dedupePlaces(dsPlaces, localPlaces);
      const ps = dedupePlaces(mergedPrimary, discPlaces);
      setResults(ps);
      sessionSet(key, ps);
      return ps;
    };

    const settle = () => {
      if (!alive) return;
      const ps = commit();
      if (localPlaces.length > 0 || (recDone && (ps.length > 0 || discDone))) {
        if (!ps.length && recErr) setSearchError(recErr);
        else setSearchError('');
        setBusy(false);
      }
    };

    // Fast non-LLM /api/search (with fallback to recommend() only if unavailable).
    fastServerSearch(q, prox, readLocalPrefs(user), controller.signal)
      .then(found => {
        if (!alive) return;
        dsPlaces = Array.isArray(found) ? found : [];
      })
      .catch(e => {
        if (!alive || e?.name === 'AbortError' || controller.signal.aborted) return;
        recErr = e?.message || 'Search failed';
        showToast('Search failed', 'error', recErr);
      })
      .finally(() => {
        recDone = true;
        settle();
      });

    // Non-blocking background enhancement via Mapbox discovery.
    discoverPlaces(q, prox, { signal: controller.signal })
      .then(found => {
        if (!alive) return;
        discPlaces = Array.isArray(found) ? found : [];
        if (discPlaces.length) rememberDiscoveries(discPlaces);
      })
      .catch(() => {})
      .finally(() => {
        discDone = true;
        if (recDone || localPlaces.length > 0) settle();
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [debouncedText, coordsBucket, retrySeq]); // eslint-disable-line react-hooks/exhaustive-deps

  function mic(){
    // A second tap stops an active recognizer instead of spawning another.
    if (listening){ try { recogRef.current?.stop(); } catch { /* ignore */ } return; }
    const S = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!S) { showToast('Voice search not supported here', 'error'); return; }
    const r = new S();
    recogRef.current = r;
    r.lang = 'en-PH';
    r.onresult = e => {
      setListening(false);
      const said = e.results?.[0]?.[0]?.transcript;
      if (!said) return;
      setText(said);
      setDebouncedText(said);
    };
    r.onerror = () => { setListening(false); showToast('Microphone unavailable', 'error'); };
    r.onend = () => setListening(false); // recognizer ended with no result: do not stick
    setListening(true);
    try { r.start(); }
    catch { setListening(false); showToast('Microphone unavailable', 'error'); }
  }

  const trimmedQuery = String(debouncedText || '').trim();
  const shown = filterPlaces(results, kind);
  const chipCounts = Object.fromEntries(KINDS.map(([, k]) => [k, filterPlaces(results, k).length]));
  const activeKindLabel = (KINDS.find(([, k]) => k === kind)?.[0] || 'matching').toLowerCase();

  return (
    <div className="search-screen">
      <div className="search-head">
        <button className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back"><ArrowLeft size={18}/></button>
        <div className="search-pill">
          <Search size={17} color="#64748B"/>
          <input
            data-testid="search-bar"
            aria-label="Search places, food, events"
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') setDebouncedText(text); }}
            placeholder="Search places, food, events..."
            className="search-input"
          />
          {text && (
            <button
              type="button"
              className="search-clear"
              data-testid="search-clear"
              aria-label="Clear search"
              onClick={() => { setText(''); setDebouncedText(''); setResults([]); setSearchError(''); setKind('all'); }}
              style={{ background:'none', border:'none', padding:4, color:'#64748B', display:'grid', placeItems:'center', cursor:'pointer' }}
            >
              <X size={15}/>
            </button>
          )}
          <button className="search-mic" data-testid="mic-btn" onClick={mic} aria-label="Voice search" style={{ opacity: listening ? .5 : 1 }}>
            <Mic size={16}/>
          </button>
        </div>
      </div>

      <div className="kind-row">
        {KINDS.map(([label, k]) => (
          <Chip key={k} flat active={kind === k} onClick={() => setKind(k)}>
            {label}{results.length > 0 ? ` (${chipCounts[k]})` : ''}
          </Chip>
        ))}
      </div>

      <div className="result-list">
        {busy && !shown.length && <p className="shimmer" style={{ fontSize:14, margin:0 }}>Searching...</p>}
        {!busy && !shown.length && !trimmedQuery && (
          <p data-testid="search-empty" style={{ color:'var(--muted-ink)', fontSize:14 }}>
            Type a place, dish, or festival to search Pangasinan.
          </p>
        )}
        {!busy && !shown.length && trimmedQuery && searchError && !results.length && (
          <div data-testid="search-error" style={{ color:'var(--muted-ink)', fontSize:14 }}>
            <p style={{ margin:'0 0 8px' }}>Search failed: {searchError}</p>
            <button type="button" className="chip active" data-testid="search-retry" onClick={() => setRetrySeq(n => n + 1)}>
              Retry
            </button>
          </div>
        )}
        {!busy && !shown.length && trimmedQuery && !searchError && results.length > 0 && kind !== 'all' && (
          <div data-testid="search-empty" style={{ color:'var(--muted-ink)', fontSize:14 }}>
            <p style={{ margin:'0 0 8px' }}>No {activeKindLabel} results for "{trimmedQuery}".</p>
            <button type="button" className="chip" onClick={() => setKind('all')}>
              Show all ({results.length})
            </button>
          </div>
        )}
        {!busy && !shown.length && trimmedQuery && !searchError && !results.length && (
          <p data-testid="search-empty" style={{ color:'var(--muted-ink)', fontSize:14 }}>
            Nothing found for "{trimmedQuery}". Try another search.
          </p>
        )}
        {shown.map(p => {
          // Distance is a property of the card, not of a successful GPS handshake:
          // the map already centres on the same coords (the fallback province
          // centre before a fix arrives), so hiding the line left a hole in the
          // mockup layout. Compute it whenever both points are real numbers.
          const placeLng = Number(p.lng), placeLat = Number(p.lat);
          const hasPlaceCoords = p.lng != null && p.lng !== '' && p.lat != null && p.lat !== ''
            && Number.isFinite(placeLng) && Number.isFinite(placeLat);
          const dist = (hasValidCoords && hasPlaceCoords)
            ? formatDistance(haversineKm(coords.lng, coords.lat, placeLng, placeLat))
            : '';
          const thumb = placeImage(p, mapboxToken());
          const rating = Number(p.rating);
          const locationText = cleanLocation(p);
          const cat = shortCategory(primaryCategory(p));
          const fee = compactFee(p.fees);
          return (
            <article
              key={p.id}
              data-testid={p.source === 'mapbox' ? 'discover-row' : 'result-row'}
              className="result-card"
              onClick={() => push({ name:'detail', place:p })}
              role="button"
              tabIndex={0}
              onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); push({ name:'detail', place:p }); } }}
            >
              <div className="result-thumb">
                <PhotoPlaceholder size={24}/>
                {thumb && (
                  <img
                    src={thumb}
                    alt={p.name}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={e => { e.currentTarget.style.display = 'none'; }}
                  />
                )}
                {rating > 0 && (
                  <span className="result-rating" aria-label={`Rated ${rating}`}>
                    <Star size={11} fill="currentColor" strokeWidth={0}/>
                    {Number.isInteger(rating) ? rating.toFixed(1) : rating}
                  </span>
                )}
              </div>

              <div className="result-main">
                {(fee || cat) && (
                  <span className={'result-fee' + (fee === 'Free' ? ' is-free' : '')}>{fee || cat}</span>
                )}
                <b className="result-name">{p.name}</b>
                <span className="result-sub">{locationText}</span>
                <div className="result-foot">
                  {dist && (
                    <span className="result-dist">
                      <MapPin size={13} strokeWidth={2.1} aria-hidden="true"/>
                      {dist} away
                    </span>
                  )}
                  <span className="result-go" aria-hidden="true"><ChevronRight size={16}/></span>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
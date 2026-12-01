import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Search, Mic, Star, MapPin, ChevronRight, Compass, X } from 'lucide-react';
import { recommend } from '../api.js';
import { readLocalPrefs } from '../prefs.js';
import { sessionGet, sessionSet } from '../sessionCache.js';
import { filterPlaces, feeLabel } from '../filters.js';
import { haversineKm, formatDistance, proximityOf } from '../geo.js';
import { Chip, PhotoPlaceholder } from '../ui.jsx';
import { placeImage, mapboxToken } from '../staticMap.js';
import { discoverPlaces } from '../discover.js';

// DYNAMIC search: always live. Session cache is only an offline hint,
// never an early return. Dataset + Mapbox discovery are always merged,
// so admin edits and new Mapbox results appear immediately.
const MAX_SESSION_DISCOVERIES = 50;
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

const KINDS = [['All','all'],['Places','places'],['Food','food'],['Events','events']];

export default function SearchResults({ query, coords, hasFix = true, push, pop, showToast, user }){
  const [text, setText] = useState(query || '');
  const [kind, setKind] = useState('all');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);
  const [listening, setListening] = useState(false);
  const recogRef = useRef(null);
  const hasValidCoords = Boolean(coords && Number.isFinite(Number(coords.lng)) && Number.isFinite(Number(coords.lat)));
  const coordsBucket = hasValidCoords ? `${Number(coords.lng).toFixed(3)},${Number(coords.lat).toFixed(3)}` : 'none';
  // Dynamic: search as you type (debounced), not just on Enter.
  const [debouncedText, setDebouncedText] = useState(query || '');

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
    const id = setTimeout(() => setDebouncedText(text), 300);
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
    let dsPlaces = [];
    let discPlaces = [];
    let recDone = false;
    let discDone = false;
    let recErr = '';

    setResults([]);
    setSearchError('');
    setBusy(true);

    const commit = () => {
      if (!alive) return [];
      const ps = dedupePlaces(dsPlaces, discPlaces);
      setResults(ps);
      sessionSet(key, ps);
      return ps;
    };

    const settle = () => {
      if (!alive) return;
      const ps = commit();
      if (recDone && (ps.length > 0 || discDone)) {
        if (!ps.length && recErr) setSearchError(recErr);
        else setSearchError('');
        setBusy(false);
      }
    };

    // Always fresh: dataset + Mapbox in parallel. Render recommend() as soon as
    // it settles with results, or wait for discoverPlaces() before clearing busy
    // when empty so there is no premature "Nothing found" flash.
    recommend(q, prox, readLocalPrefs(user), controller.signal)
      .then(res => {
        if (!alive) return;
        dsPlaces = Array.isArray(res?.places) ? res.places : [];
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

    discoverPlaces(q, prox, { signal: controller.signal })
      .then(found => {
        if (!alive) return;
        discPlaces = Array.isArray(found) ? found : [];
        if (discPlaces.length) rememberDiscoveries(discPlaces);
      })
      .catch(() => {})
      .finally(() => {
        discDone = true;
        if (recDone) settle();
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
    <div style={{ flex:1, overflowY:'auto' }}>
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
          const dist = (hasFix && hasValidCoords) ? formatDistance(haversineKm(coords.lng, coords.lat, p.lng, p.lat)) : '';
          const thumb = placeImage(p, mapboxToken());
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
                <PhotoPlaceholder size={22}/>
                {thumb && (
                  <img
                    src={thumb}
                    alt={p.name}
                    loading="lazy"
                    onError={e => { e.currentTarget.style.display = 'none'; }}
                    style={{ position:'absolute', inset:0, width:'100%', height:'100%', objectFit:'cover' }}
                  />
                )}
                {Number(p.rating) > 0 && (
                  <span className="result-rating">
                    <Star size={10} fill="currentColor" strokeWidth={0}/> {p.rating}
                  </span>
                )}
              </div>

              <div className="result-main">
                {p.source === 'mapbox' && (
                  <span data-testid="discover-tag" className="result-tag"><Compass size={10} strokeWidth={2.6}/>Discovered</span>
                )}
                {p.fees != null && <span className="result-fee">{feeLabel(p.fees)}</span>}
                <b className="result-name">{p.name}</b>
                <p className="result-addr">{p.address || (p.hint ? p.hint + ', Pangasinan' : 'Pangasinan')}</p>
                {dist && (
                  <p className="result-dist">
                    <MapPin size={12}/> {dist} away
                  </p>
                )}
              </div>

              <span className="result-go"><ChevronRight size={16}/></span>
            </article>
          );
        })}
      </div>
    </div>
  );
}
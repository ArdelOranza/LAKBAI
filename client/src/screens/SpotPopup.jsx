import { useEffect, useRef, useState } from 'react';
import {
  Waves, UtensilsCrossed, Mountain, Landmark, Camera, Maximize2,
  Star, MapPin, Navigation, CirclePlus, CircleCheck,
} from 'lucide-react';
import { useAuth } from '../AuthContext.jsx';
import { saveFavorite, listFavorites } from '../store.js';
import { haversineKm, formatDistance } from '../geo.js';
import { fetchRoute, routeDistanceLabel, routeDurationLabel } from '../directions.js';
import { dragOffset, shouldDismiss } from '../sheetDrag.js';
import { popupBlurb } from '../popupBlurb.js';
import { FALLBACK_CENTER } from '../App.jsx';
import { PrimaryBtn, PhotoPlaceholder } from '../ui.jsx';
import { placeImage, mapboxToken } from '../staticMap.js';

const VIBES = [
  [/beach|coast|island|sea|shore/i, 'Coastal Wonder', Waves],
  [/food|dining|restaurant|cafe|grill|market|eat/i, 'Local Flavor', UtensilsCrossed],
  [/festival|event|fiesta/i, 'Festival Pick', Landmark],
  [/nature|waterfall|mountain|hike|camp|forest|river/i, 'Nature Escape', Mountain],
  [/histor|cultur|museum|church|heritage/i, 'Heritage Stop', Landmark],
];
function vibeFor(spot){
  const hay = [spot.name, spot.blurb, ...(spot.categories || [])].join(' ');
  const hit = VIBES.find(([re]) => re.test(hay));
  return hit ? { label: hit[1], Icon: hit[2] } : { label: 'Local Spot', Icon: MapPin };
}

function validCoord(v){
  return v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v));
}

export default function SpotPopup({ spot, coords, pop, push, showToast, user, setTab, openDirections, askLakbAI }){
  const { user: authUser } = useAuth();
  const u = user || authUser;
  const [slide, setSlide] = useState(0);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [broken, setBroken] = useState({});
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef(null);
  const dragYRef = useRef(0);
  const pointerClosed = useRef(false);
  const trackRef = useRef(null);
  const rawPhotos = Array.isArray(spot.photos) ? spot.photos.filter(u => typeof u === 'string' && u.trim()) : [];
  const barePhoto = typeof spot.photo === 'string' && spot.photo.trim() && !/\/wiki\/File:/i.test(spot.photo) ? spot.photo.trim() : null;
  const mergedPhotos = barePhoto && !rawPhotos.includes(barePhoto) ? [barePhoto, ...rawPhotos] : rawPhotos;
  const photos = mergedPhotos.length ? mergedPhotos : null;
  // U14-A: located spot with no photos gallery still shows a real image — the
  // Wikimedia photo when one exists, otherwise its static map — never icons.
  const gallery = photos || (() => {
    const img = placeImage(spot, mapboxToken(), { width: 600, height: 340 });
    return img ? [img] : null;
  })();
  const count = gallery ? gallery.length : 1;
  // Distance is only meaningful with a real fix — measuring from the fallback
  // centre fabricates drive times when location permission is off.
  const hasFix = coords && Number.isFinite(coords.lng) && Number.isFinite(coords.lat)
    && !(coords.lng === FALLBACK_CENTER.lng && coords.lat === FALLBACK_CENTER.lat);
  const km = hasFix ? haversineKm(coords.lng, coords.lat, spot.lng, spot.lat) : null;
  const vibe = vibeFor(spot);
  const hasDest = validCoord(spot.lng) && validCoord(spot.lat);

  // Real road distance — the same Mapbox route the directions screen shows — so
  // the popup never labels a crow-flies guess as an accurate distance. While the
  // route loads (or if it can't be fetched) it keeps the crow-flies estimate,
  // with no misleading label.
  const [route, setRoute] = useState(null);
  useEffect(() => {
    if (!hasFix || !hasDest) { setRoute(null); return undefined; }
    const ctrl = new AbortController();
    setRoute(null);
    fetchRoute({ from: coords, to: { lng: Number(spot.lng), lat: Number(spot.lat) }, token: mapboxToken(), signal: ctrl.signal })
      .then(r => { if (!ctrl.signal.aborted) setRoute(r); })
      .catch(() => { /* keep the estimate */ });
    return () => ctrl.abort();
  }, [hasFix, hasDest, spot.lng, spot.lat]); // eslint-disable-line react-hooks/exhaustive-deps

  const distanceText = route
    ? `${routeDistanceLabel(route.distanceM)} · ${routeDurationLabel(route.durationS)}`
    : (km != null ? formatDistance(km) : null);

  useEffect(() => {
    let alive = true;
    listFavorites(u).then(r => { if (alive) setSaved((r.data || []).some(f => f.place_id === spot.id)); });
    return () => { alive = false; };
  }, [spot.id, u?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') pop(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pop]);

  const rating = typeof spot.rating === 'number' ? spot.rating : null;
  const reviewCount = typeof spot.reviews === 'number' ? spot.reviews : 0;

  function goTo(i){
    setSlide(i);
    const el = trackRef.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior:'smooth' });
  }
  async function saveTrip(){
    if (saving || saved) return;
    setSaving(true);
    try {
      const res = await saveFavorite(u, spot);
      if (res?.error) {
        const msg = typeof res.error === 'string'
          ? res.error
          : (res.error.message || (u ? 'Could not save to Trip' : 'Sign in to save'));
        showToast(msg, 'error');
        return;
      }
      setSaved(true);
      showToast('Added to Trip');
    } catch (e) {
      showToast(e?.message || 'Could not save to Trip', 'error');
    } finally {
      setSaving(false);
    }
  }
  function setDrag(v){
    dragYRef.current = v;
    setDragY(v);
  }
  function grabDown(e){
    pointerClosed.current = false;
    dragStart.current = e.clientY;
    setDragging(true);
    setDrag(0);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* older Safari */ }
  }
  function grabMove(e){
    if (dragStart.current == null) return;
    setDrag(dragOffset(dragStart.current, e.clientY));
  }
  function grabEnd(){
    if (dragStart.current == null) return;
    const dy = dragYRef.current;
    dragStart.current = null;
    setDragging(false);
    if (shouldDismiss(dy) || dy < 5) {
      pointerClosed.current = true;
      pop();
      return;
    }
    setDrag(0);
  }
  function grabCancel(){
    if (dragStart.current == null) return;
    dragStart.current = null;
    setDragging(false);
    setDrag(0);
  }
  function grabClick(){
    if (pointerClosed.current) { pointerClosed.current = false; return; }
    pop();
  }
  return (
    <aside
      className="spot-sheet"
      data-testid="spot-sheet"
      role="dialog"
      aria-label={spot.name}
      style={{
        transform:`translate(-50%, ${dragY}px)`,
        transition: dragging ? 'none' : 'transform .28s cubic-bezier(.22,1,.36,1)',
      }}
    >
      <button
        className="grab-btn"
        data-testid="close-spot"
        aria-label="Close sheet"
        onPointerDown={grabDown}
        onPointerMove={grabMove}
        onPointerUp={grabEnd}
        onPointerCancel={grabCancel}
        onClick={grabClick}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pop(); } }}
        style={{ touchAction:'none', cursor:'grab' }}
      />

      <div className="spot-scroll">
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:10, marginBottom:10 }}>
          <span className="spot-vibe">
            <vibe.Icon size={11}/> {vibe.label}
          </span>
          {distanceText && (
            <span style={{ display:'inline-flex', alignItems:'center', gap:5, fontSize:12, color:'var(--ink)', fontWeight:600 }}>
              <Navigation size={14} color="var(--muted-ink)"/> {distanceText}
            </span>
          )}
        </div>

        <div style={{ position:'relative', borderRadius:16, overflow:'hidden', background:'#EDF1F7' }}>
          <div ref={trackRef} onScroll={e => { const i = Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)); if (i !== slide) setSlide(i); }} style={{ display:'flex', overflowX:'auto', scrollSnapType:'x mandatory', height:150, scrollbarWidth:'none' }}>
            {(gallery || [0]).map((src, i) => (
              <div key={i} style={{ flex:'0 0 100%', scrollSnapAlign:'center', position:'relative' }}>
                {gallery && !broken[src]
                  ? (
                    <img
                      src={src}
                      alt={spot.name}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={() => setBroken(prev => (prev[src] ? prev : { ...prev, [src]: true }))}
                      style={{ width:'100%', height:'100%', objectFit:'cover' }}
                    />
                  )
                  : <PhotoPlaceholder size={30}/>}
              </div>
            ))}
          </div>

          {photos && (
            <span data-testid="photo-count" style={{ position:'absolute', left:10, bottom:10, display:'inline-flex', alignItems:'center', gap:5, background:'rgba(10,37,64,.62)', color:'#fff', borderRadius:8, padding:'4px 9px', fontSize:10.5, fontWeight:600 }}>
              <Camera size={11}/> {photos.length} {photos.length === 1 ? 'Photo' : 'Photos'}
            </span>
          )}

          <button
            aria-label="Open full details"
            onClick={() => { pop(); push({ name:'detail', place: spot }); }}
            style={{ position:'absolute', right:10, bottom:10, width:34, height:34, borderRadius:'50%', background:'#fff', border:'none', color:'var(--ink)', display:'grid', placeItems:'center', padding:0, boxShadow:'0 4px 10px rgba(10,37,64,.18)' }}
          >
            <Maximize2 size={15}/>
          </button>

          {count > 1 && (
            <div style={{ position:'absolute', left:'50%', transform:'translateX(-50%)', bottom:8, display:'flex', gap:5 }}>
              {Array.from({ length: count }, (_, i) => <button key={i} aria-label={'Slide ' + (i + 1)} onClick={() => goTo(i)} style={{ width:6, height:6, borderRadius:'50%', border:'none', background:i === slide ? '#fff' : 'rgba(255,255,255,.5)', padding:0 }}/>)}
            </div>
          )}
        </div>

        <div style={{ display:'flex', alignItems:'flex-start', gap:10, marginTop:10 }}>
          <h3 className="spot-name" style={{ margin:0, flex:1, minWidth:0, fontSize:22, fontWeight:600, letterSpacing:'-.02em', lineHeight:1.2 }}>{spot.name}</h3>
          {rating != null && (
            <div style={{ textAlign:'right', flex:'0 0 auto', paddingTop:2 }}>
              <span style={{ display:'inline-flex', alignItems:'center', gap:4, background:'#F7F9FC', border:'1px solid #EDF1F7', borderRadius:999, padding:'3px 9px', fontSize:12.5, fontWeight:700 }}>
                <Star size={12} fill="var(--accent)" color="var(--accent)"/> {Number(rating).toFixed(1)}
              </span>
              {reviewCount > 0 && <div style={{ fontSize:10, color:'var(--muted-ink)', marginTop:3 }}>{reviewCount.toLocaleString()} reviews</div>}
            </div>
          )}
        </div>

        <p style={{ margin:'6px 0 0', fontSize:12.5, display:'flex', alignItems:'center', gap:5 }}>
          <MapPin size={13} color="var(--accent)"/>
          <span>{spot.address || [spot.town, 'Pangasinan'].filter(Boolean).join(', ')}</span>
        </p>

        <p style={{ margin:'8px 0 0', fontSize:13, lineHeight:1.55, color:'#475569' }}>
          {popupBlurb(spot)}
        </p>

        <div style={{ margin:'14px 0 2px' }}>
          {saved ? (
            <div style={{ display:'grid', gap:8 }}>
              <div style={{ display:'flex', gap:10, alignItems:'center' }}>
                <button
                  type="button"
                  className="round-action"
                  data-testid="spot-directions"
                  aria-label="Directions"
                  disabled={!hasDest}
                  onClick={() => openDirections?.(spot)}
                >
                  <Navigation size={17}/>
                </button>
                <div style={{ flex:1 }}>
                  <button className="primary-btn" data-testid="spot-save" disabled style={{ background:'var(--primary)', opacity:1 }}>
                    <CircleCheck size={18}/> Added to Trip
                  </button>
                </div>
              </div>
              <button
                className="secondary-btn"
                data-testid="spot-ask"
                onClick={() => { pop(); if (askLakbAI) askLakbAI(spot); else setTab && setTab('chat'); }}
              >
                Ask LakbAI
              </button>
            </div>
          ) : (
            <div style={{ display:'flex', gap:10, alignItems:'center' }}>
              <button
                type="button"
                className="round-action"
                data-testid="spot-directions"
                aria-label="Directions"
                disabled={!hasDest}
                onClick={() => openDirections?.(spot)}
              >
                <Navigation size={17}/>
              </button>
              <div style={{ flex:1 }}>
                <PrimaryBtn testid="spot-save" disabled={saving} onClick={saveTrip}><CirclePlus size={18}/> {saving ? 'Saving…' : 'Save to Trip'}</PrimaryBtn>
              </div>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

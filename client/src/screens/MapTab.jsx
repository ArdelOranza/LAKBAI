import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, UtensilsCrossed, Coffee, MapPin, LocateFixed, BedDouble, MapPinPlus, Church, Shapes, Landmark, Trees, ShoppingBag, Mountain, Building2, Droplets } from 'lucide-react';
import { HomeBeaches } from '../icons.jsx';
import { mapMatches } from '../filters.js';
import { kindsOf } from '../kinds.js';
import { PIN_DETAIL_ZOOM, pinTier, densityFor } from '../mapDensity.js';
import { fetchCatalogue } from '../catalogue.js';
import { haversineKm } from '../geo.js';
import { FALLBACK_CENTER } from '../App.jsx';
import { Map, MapMarker, MarkerContent } from '@/components/ui/map';
import { pinPhoto } from '../pinPhoto.js';
import { mergePins } from '../pinDedupe.js';
import { Chip } from '../ui.jsx';
import { attachCarouselDrag } from '../carousel.js';
import SpotPopup from './SpotPopup.jsx';
import AddPlace from './AddPlace.jsx';

const RADII = [[null,'All Pangasinan'],[1,'1 km'],[5,'Within 5 km'],[10,'10 km']];
const RADIUS_ZOOM = { 1: 13, 5: 11.5, 10: 10.5 };
const ALL_ZOOM = 9.5;
const easeOut = t => 1 - Math.pow(1 - t, 3);
const FILTERS = [
  ['All', MapPin],
  ['Hotels', BedDouble],
  ['Restaurants', UtensilsCrossed],
  ['Beaches', HomeBeaches],
  ['Churches', Church],
  ['Others', Shapes],
];

/** Short label for a map name pill — the full name stays in title/aria. */
function shortName(name){
  const n = String(name || '').replace(/\s*\(.*$/, '').trim();
  return n.length > 22 ? n.slice(0, 21).trimEnd() + '…' : n;
}

// Google-Maps behaviour for a close-view pin: a place with a photo keeps the
// photo; a place without one (or whose photo fails) shows a coloured circular
// category badge with a white glyph, like the POI badges in Google Maps.
// Far pins are untouched — they stay teardrop dots.
const ICONS = {
  beach: HomeBeaches, food: UtensilsCrossed, cafe: Coffee, hotel: BedDouble,
  church: Church, museum: Landmark, park: Trees, shopping: ShoppingBag,
  nature: Mountain, water: Droplets, civic: Building2, other: MapPin,
};
/** The closest Google-Maps POI category: an icon key plus a colour tone. */
function poiOf(place){
  const p = place || {};
  const hay = [p.name, ...(p.categories || []), ...(p.tags || [])].join(' ').toLowerCase();
  const kinds = kindsOf(p);
  if (kinds.includes('church')) return { icon: 'church', tone: 'church' };
  if (kinds.includes('restaurant')){
    return /caf[eé]|coffee|milk ?tea|tea house|bakery|bakeshop|patisserie/.test(hay)
      ? { icon: 'cafe', tone: 'food' }
      : { icon: 'food', tone: 'food' };
  }
  if (kinds.includes('hotel')) return { icon: 'hotel', tone: 'hotel' };
  if (kinds.includes('beach')) return { icon: 'beach', tone: 'beach' };
  if (/museum/.test(hay)) return { icon: 'museum', tone: 'culture' };
  if (/park|plaza|garden|grounds|memorial|playground/.test(hay)) return { icon: 'park', tone: 'park' };
  if (/mall|shopping|market|store|merchandise|commercial|boutique|pasalubong/.test(hay)) return { icon: 'shopping', tone: 'shopping' };
  if (/water|treatment|dam|reservoir|river|falls?|spring/.test(hay)) return { icon: 'water', tone: 'nature' };
  if (/cave|island|mountain|nature|forest|protected|lagoon|reef|marine/.test(hay)) return { icon: 'nature', tone: 'nature' };
  if (/heritage|historical|cultural|ancestral|shrine|monument/.test(hay)) return { icon: 'museum', tone: 'culture' };
  if (/hall|government|office|barangay|civic|capitol|municipal|terminal|station|school|university/.test(hay)) return { icon: 'civic', tone: 'civic' };
  return { icon: 'other', tone: 'other' };
}

/**
 * Google-Maps-style marker: a round badge centred on the place, with the name
 * beside it.
 *  - far zoom: a compact coloured circle with a white category glyph;
 *  - close view: a larger badge where a real photo wins, otherwise the glyph.
 * Both keep anchor="center", so the badge itself marks the coordinate.
 */
function PinMark({ photo, bubble, poi = { icon: 'other', tone: 'other' } }){
  const [failedSrc, setFailedSrc] = useState(null);
  const showPhoto = Boolean(photo) && failedSrc !== photo;
  const Glyph = ICONS[poi.icon] || MapPin;
  const glyph = <Glyph className="pin-glyph" size={bubble ? 17 : 15} strokeWidth={2.5} aria-hidden="true"/>;
  if (bubble){
    return (
      <span className={'pin-bubble' + (showPhoto ? ' has-photo' : ' k-' + poi.tone)} aria-hidden="true">
        {showPhoto ? (
          <img
            key={photo}
            className="pin-photo"
            src={photo}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailedSrc(photo)}
          />
        ) : glyph}
      </span>
    );
  }
  return (
    <span className={'pin-badge k-' + poi.tone} aria-hidden="true">
      {glyph}
    </span>
  );
}

/** True when two screen boxes touch (with a little breathing room). */
function overlaps(a, b, pad){
  return !(a.right + pad < b.left || b.right + pad < a.left || a.bottom + pad < b.top || b.bottom + pad < a.top);
}

/**
 * Google-Maps-style declutter, done in screen space after the map settles.
 * Pins that would stack on top of a higher-priority pin step aside, and a name
 * label yields only when another label already owns that patch of map. Names
 * are laid out at every zoom, so the map is readable without tapping each pin.
 * Nothing is removed from the data — it fades back in as soon as the traveller
 * pans or zooms to give it room.
 */
function declutterPins(root){
  if (!root) return;
  const pins = Array.from(root.querySelectorAll('button.spot-pin'));
  if (!pins.length) return;
  pins.forEach(p => p.classList.remove('is-hidden', 'label-hidden', 'label-right'));
  const priority = p => p.classList.contains('active') ? 0 : p.dataset.pin === 'spot' ? 1 : p.dataset.pin === 'discover' ? 3 : 2;
  const ordered = pins
    .map((p, i) => ({ p, i, r: priority(p) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(x => x.p);
  const mapBox = root.getBoundingClientRect();
  const keptPins = [];
  const keptNames = [];
  for (const pin of ordered){
    const box = pin.getBoundingClientRect();
    if (!box.width || !box.height) continue; // hidden tab / not laid out yet
    if (keptPins.some(b => overlaps(box, b, 1))){ pin.classList.add('is-hidden'); continue; }
    keptPins.push(box);
    const name = pin.querySelector('.pin-name');
    if (!name) continue;
    // Labels sit to the left of the pin; flip one that would run off the left
    // edge, then measure where it actually landed before deciding collisions.
    pin.classList.remove('label-right');
    if (name.getBoundingClientRect().left < mapBox.left + 6) pin.classList.add('label-right');
    const label = name.getBoundingClientRect();
    if (!label.width) continue;
    // Only another name can hide a name. A neighbouring pin sits beside the
    // text in Google Maps too, and blanking the label there loses the place.
    if (keptNames.some(b => overlaps(label, b, 1))) pin.classList.add('label-hidden');
    else keptNames.push(label);
  }
}


export default function MapTab({ coords, push, showToast, user, setTab, openDirections, requestFix, askLakbAI }){
  const [radius, setRadius] = useState(5);
  const [filter, setFilter] = useState('All');
  // The one shared catalogue (curated + community + dataset), not a per-query
  // recommendation: every pin here is also a row in the Dining/Beaches lists.
  const [places, setPlaces] = useState([]);
  const [selectedSpot, setSelectedSpot] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // A real GPS fix has arrived — until then coords are the Pangasinan fallback,
  // which must not be shown as "You are here" or used to filter pins.
  const validCoords = Boolean(coords && Number.isFinite(coords.lng) && Number.isFinite(coords.lat));
  const hasFix = validCoords && !(coords.lng === FALLBACK_CENTER.lng && coords.lat === FALLBACK_CENTER.lat);
  const safeLng = validCoords ? coords.lng : FALLBACK_CENTER.lng;
  const safeLat = validCoords ? coords.lat : FALLBACK_CENTER.lat;
  const [viewport, setViewport] = useState({ center: [safeLng, safeLat], zoom: RADIUS_ZOOM[5] });
  const [centeredOnFix, setCenteredOnFix] = useState(false);
  const [following, setFollowing] = useState(false);
  // While the traveler pans, the map is the source of truth: only crossing the
  // detail threshold touches the DOM, so 80 markers are never re-rendered on
  // an animation frame (that is what made zooming feel heavy).
  const detailedRef = useRef(false);
  // The close-view flag also decides whether pins may carry a photo, so it is
  // real state (one render per threshold crossing), not only a CSS class.
  const [detailed, setDetailed] = useState(false);
  // How many pins the current zoom can carry: 0 far, 1 mid, 2 close. This is
  // what keeps a province view clean instead of showing all 136 places at once.
  const [tier, setTier] = useState(() => pinTier(RADIUS_ZOOM[5]));
  const tierRef = useRef(tier);
  const viewRef = useRef(viewport);
  const mapRef = useRef(null);
  const shellRef = useRef(null);
  const categoryRowRef = useRef(null);
  const distanceRowRef = useRef(null);
  const declutterTimer = useRef(0);
  const hadSelectedRef = useRef(false);
  const lastFollowedRef = useRef(null);
  const boundMapRef = useRef(null);
  const unbindMapRef = useRef(null);

  function markDetail(on){
    if (detailedRef.current === on) return;
    detailedRef.current = on;
    setDetailed(on);
    shellRef.current?.classList.toggle('pins-far', !on);
  }

  /** Track the zoom tier (and the close-view flag) from one zoom value. */
  function markZoom(zoom){
    const next = pinTier(zoom);
    if (next !== tierRef.current){
      tierRef.current = next;
      setTier(next);
    }
    markDetail(zoom >= PIN_DETAIL_ZOOM);
  }

  function scheduleDeclutter(){
    clearTimeout(declutterTimer.current);
    declutterTimer.current = setTimeout(() => declutterPins(shellRef.current), 90);
  }

  function bindMapEvents(){
    const map = mapRef.current;
    if (!map || map === boundMapRef.current || typeof map.on !== 'function') return;
    unbindMapRef.current?.();
    boundMapRef.current = map;
    const onMoveEnd = () => scheduleDeclutter();
    const onDragStart = () => setFollowing(false);
    const onZoomStart = (e) => { if (e?.originalEvent) setFollowing(false); };
    map.on('moveend', onMoveEnd);
    map.on('dragstart', onDragStart);
    map.on('zoomstart', onZoomStart);
    unbindMapRef.current = () => {
      map.off?.('moveend', onMoveEnd);
      map.off?.('dragstart', onDragStart);
      map.off?.('zoomstart', onZoomStart);
    };
  }

  function onViewChange(v){
    bindMapEvents();
    viewRef.current = v;
    markZoom(v.zoom);
    scheduleDeclutter();
  }

  function moveTo(center, zoom){
    bindMapEvents();
    const next = { ...viewRef.current, center, ...(zoom != null ? { zoom } : {}) };
    viewRef.current = next;
    const map = mapRef.current;
    if (map && typeof map.easeTo === 'function'){
      if (typeof map.once === 'function') {
        map.once('moveend', scheduleDeclutter);
      }
      map.easeTo({ center, ...(zoom != null ? { zoom } : {}), duration: 560, easing: easeOut });
      // A controlled map can suppress its own `move` echo, so trust the zoom we
      // just asked for: the pin state must follow the radius tap immediately.
      if (zoom != null) markZoom(zoom);
      return;
    }
    if (zoom != null) markZoom(zoom);
    setViewport(next);
    scheduleDeclutter();
  }

  function pickRadius(km){
    setRadius(km);
    if (km == null) {
      setFollowing(false);
      moveTo([FALLBACK_CENTER.lng, FALLBACK_CENTER.lat], ALL_ZOOM);
      return;
    }
    if (!hasFix) {
      requestFix?.();
      showToast(`Turn on location to filter within ${km} km`);
    }
    const target = hasFix ? [coords.lng, coords.lat] : viewRef.current.center;
    moveTo(target, RADIUS_ZOOM[km]);
  }

  // Google-Maps behaviour: tapping a pin eases the map so the pin sits above
  // the bottom sheet instead of behind it. No zoom jump — only the padding.
  function selectSpot(spot){
    setFollowing(false);
    setSelectedSpot(spot);
    const map = mapRef.current;
    if (!map || typeof map.easeTo !== 'function') return;
    const bottom = Math.min(Math.round((window.innerHeight || 700) * 0.34), 280);
    map.easeTo({ center: [spot.lng, spot.lat], padding: { top: 0, bottom, left: 0, right: 0 }, duration: 520, easing: easeOut });
  }

  // Reset bottom padding whenever the spot sheet closes (popup close, filter,
  // radius, FAB, or spot leaving the visible set).
  useEffect(() => {
    if (selectedSpot) {
      hadSelectedRef.current = true;
      return;
    }
    if (hadSelectedRef.current) {
      hadSelectedRef.current = false;
      mapRef.current?.easeTo?.({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 240 });
    }
  }, [selectedSpot]);

  // First real GPS fix re-centres unless the traveler already chose the whole
  // province ("All Pangasinan"). Later fixes only move the view when the user
  // is in "following" mode (tapped Locate) — otherwise the map feels drunk on
  // every GPS jitter step.
  useEffect(() => {
    if (!hasFix || centeredOnFix) return;
    setCenteredOnFix(true);
    if (radius == null) return;
    moveTo([coords.lng, coords.lat], viewRef.current.zoom);
  }, [hasFix, centeredOnFix, coords?.lng, coords?.lat, radius]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!hasFix || !following) {
      lastFollowedRef.current = null;
      return;
    }
    const key = `${coords.lng},${coords.lat}`;
    if (lastFollowedRef.current === key) return;
    lastFollowedRef.current = key;
    moveTo([coords.lng, coords.lat]);
  }, [coords?.lng, coords?.lat, hasFix, following]); // eslint-disable-line react-hooks/exhaustive-deps

  function locateMe(){
    const asked = requestFix?.();
    if (!hasFix){
      if (asked === false) { showToast('Location is unavailable on this device', 'error'); return; }
      // Wait for the fresh fix, then the first-fix effect centres the map.
      lastFollowedRef.current = null;
      setFollowing(true);
      showToast('Finding your location…');
      return;
    }
    lastFollowedRef.current = `${coords.lng},${coords.lat}`;
    moveTo([coords.lng, coords.lat], 14);
    setCenteredOnFix(true);
    setFollowing(true);
  }

  useEffect(() => {
    const offs = [
      attachCarouselDrag(categoryRowRef.current),
      attachCarouselDrag(distanceRowRef.current),
    ];
    return () => offs.forEach(off => off());
  }, []);

  useEffect(() => () => {
    clearTimeout(declutterTimer.current);
    unbindMapRef.current?.();
  }, []);

  // Any render that changes pins re-runs the declutter; the work itself is
  // debounced and only touches classes, never React state.
  useEffect(() => {
    bindMapEvents();
    scheduleDeclutter();
  });

  useEffect(() => {
    let alive = true;
    const load = (showSpinner) => {
      if (showSpinner) setBusy(true);
      fetchCatalogue()
        .then(list => { if (alive) setPlaces(list || []); })
        .catch(e => { if (alive && showSpinner) showToast('Offline — places load when the app has been opened online once', 'error', e.message); })
        .finally(() => { if (alive && showSpinner) setBusy(false); });
    };
    load(true);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A filter or radius change closes a popup that no longer belongs to the
  // visible set. GPS jitter must not: only close when the place actually
  // leaves the visible set (the effect below), not on every coordinate tick.
  useEffect(() => { setSelectedSpot(null); }, [filter, radius]);

  const withinRadius = place => {
    if (radius == null || !hasFix || !Number.isFinite(place.lng) || !Number.isFinite(place.lat)) return true;
    const km = haversineKm(coords.lng, coords.lat, place.lng, place.lat);
    return km == null || km <= radius;
  };
  // Places without coordinates can't be pinned — drop them, never render an
  // invalid marker. "All" means tourism spots (beach / church / other), so a
  // restaurant or hotel pin only appears under its own chip.
  const filtered = useMemo(() => places.filter(p => Number.isFinite(p.lng) && Number.isFinite(p.lat) && mapMatches(p, filter) && withinRadius(p)), [places, filter, radius, hasFix, coords?.lng, coords?.lat]); // eslint-disable-line react-hooks/exhaustive-deps

  // One pin per place. The catalogue already reconciles the curated spots with
  // the dataset (that is the whole point of the union), but the same building
  // can still arrive twice. Mall tenants never merge: proximity alone cannot
  // tell one business from the next.
  const shown = useMemo(
    () => mergePins({ spots: filtered }),
    [filtered],
  );

  // Zoom decides how many pins the map can carry. The far view keeps the most
  // prominent places spread across towns; zooming in reveals the rest.
  const pins = useMemo(
    () => densityFor(shown.spots, tier),
    [shown, tier],
  );

  // Close the popup only when its place is genuinely gone from the visible
  // set (filtered out, moved beyond the radius, or thinned out at this zoom).
  // A GPS jitter tick that keeps the same place visible leaves it open.
  useEffect(() => {
    if (!selectedSpot) return;
    const visible = pins.some(s => s.id === selectedSpot.id);
    if (!visible) setSelectedSpot(null);
  }, [pins, selectedSpot]);

  return (
    <div ref={shellRef} className="pins-far" style={{ position:'relative', flex:1, minHeight:0, display:'flex', flexDirection:'column' }}>
      <Map
        ref={mapRef}
        viewport={viewport}
        onViewportChange={onViewChange}
        onUserPan={() => setFollowing(false)}
        center={[safeLng, safeLat]}
        zoom={radius == null ? ALL_ZOOM : RADIUS_ZOOM[radius]}
        theme="light"
        className="absolute inset-0"
      >
        {hasFix && (
          <MapMarker longitude={coords.lng} latitude={coords.lat}>
            <MarkerContent>
              <span
                data-testid="you-marker"
                role="img"
                aria-label="Your location"
                title="You are here"
                style={{
                  display:'inline-flex', alignItems:'center', gap:6,
                  background:'var(--primary)', color:'#fff',
                  border:'2px solid #fff', borderRadius:999,
                  padding:'4px 10px 4px 5px',
                  fontSize:11, fontWeight:800, letterSpacing:.3,
                  boxShadow:'0 8px 20px rgba(15,23,42,.35)',
                  whiteSpace:'nowrap',
                }}
              >
                <span className="userdot" style={{ width:12, height:12, flex:'0 0 12px' }} />
                You{coords.accuracy != null ? ` ±${Math.round(coords.accuracy)}m` : ''}
              </span>
            </MarkerContent>
          </MapMarker>
        )}
        {pins.map(s => {
          const active = selectedSpot && selectedSpot.id === s.id;
          return (
            <MapMarker key={'spot-' + s.id} longitude={s.lng} latitude={s.lat} anchor="center" onClick={() => selectSpot(s)}>
              <MarkerContent>
                <button className={'spot-pin' + (detailed ? ' bubble' : '') + (active ? ' active' : '')} data-pin="spot" title={s.name} aria-label={s.name}>
                  <PinMark photo={pinPhoto(s, detailed)} bubble={detailed} poi={poiOf(s)}/>
                  <span className="pin-name">{active ? s.name : shortName(s.name)}</span>
                </button>
              </MarkerContent>
            </MapMarker>
          );
        })}
      </Map>

      <div style={{ position:'absolute', top:12, left:12, right:12, zIndex:20, background:'rgba(255,255,255,.97)', borderRadius:999, padding:'11px 16px', boxShadow:'0 10px 24px -14px rgba(15,23,42,.3)', display:'flex', alignItems:'center', gap:8, cursor:'pointer' }} onClick={() => push({ name:'search', query:'' })} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); push({ name:'search', query:'' }); } }}>
        <Search size={17} color="var(--muted-ink)"/>
        <span style={{ color:'var(--muted-ink)', fontSize:14 }}>Search places, food, events…</span>
      </div>

      <div className="map-filters">
        <div className="map-chips" data-row="categories" ref={categoryRowRef}>
          {FILTERS.map(([f, Icon]) => (
            <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
              <span style={{ display:'inline-flex', alignItems:'center', gap:6 }}><Icon size={14}/>{f}</span>
            </Chip>
          ))}
        </div>
        <div className="map-chips" data-row="distance" ref={distanceRowRef}>
          {RADII.map(([km, label]) => <Chip key={String(km)} active={radius === km} onClick={() => pickRadius(km)} testid={'radius-' + (km == null ? 'all' : km)}>{label}</Chip>)}
        </div>
        {busy && <div style={{ justifySelf:'start' }}><span className="shimmer chip" style={{ background:'#fff' }}>Loading nearby…</span></div>}
        {!busy && !shown.spots.length && (
          <div style={{ display:'grid', gap:6, justifyItems:'start' }}>
            <span className="chip" style={{ background:'#fff' }}>No stops here yet — widen the radius.</span>
            <button type="button" data-testid="add-place-link" onClick={() => setAddOpen(true)} style={{ background:'none', border:'none', padding:'2px 4px', fontSize:12.5, fontWeight:600, color:'var(--primary)' }}>
              Can't find it? Add a missing place
            </button>
          </div>
        )}
        {!busy && shown.spots.length > 0 && (
          <div style={{ justifySelf:'start' }}>
            <span className="chip" style={{ background:'#fff' }}>{shown.spots.length} place{shown.spots.length === 1 ? '' : 's'}{filter === 'All' ? '' : ' · ' + filter.toLowerCase()}{pins.length < shown.spots.length ? ` · ${pins.length} shown` : ''}</span>
          </div>
        )}
      </div>

      <button
        type="button"
        data-testid="locate-me"
        aria-label="Locate me"
        title={hasFix ? 'Centre on my location' : 'Waiting for GPS…'}
        onClick={locateMe}
        style={{ position:'absolute', right:12, bottom:'calc(78px + var(--safe-bottom))', zIndex:20, width:46, height:46, borderRadius:'50%', border:'1px solid #EDF1F7', background:'#fff', color:'var(--primary)', display:'grid', placeItems:'center', boxShadow:'0 10px 24px -12px rgba(15,23,42,.45)', padding:0 }}
      >
        <LocateFixed size={20}/>
      </button>

      <button
        type="button"
        data-testid="add-place-fab"
        aria-label="Add a missing place"
        title="Add a missing place"
        onClick={() => { setSelectedSpot(null); setAddOpen(true); }}
        style={{ position:'absolute', right:12, bottom:'calc(134px + var(--safe-bottom))', zIndex:20, width:48, height:48, borderRadius:'50%', border:'1px solid #EDF1F7', background:'#fff', color:'var(--primary)', display:'grid', placeItems:'center', boxShadow:'0 10px 24px -12px rgba(10,37,64,.28)', padding:0 }}
      >
        <MapPinPlus size={22}/>
      </button>

      {selectedSpot && <SpotPopup key={selectedSpot.id} spot={selectedSpot} coords={coords} pop={() => setSelectedSpot(null)} push={push} setTab={setTab} showToast={showToast} user={user} openDirections={openDirections} askLakbAI={askLakbAI} />}
      {addOpen && <AddPlace coords={coords} hasFix={hasFix} requestFix={requestFix} pop={() => setAddOpen(false)} showToast={showToast} user={user} />}
    </div>
  );
}

import { useEffect, useState } from 'react';
import {
  ArrowLeft, Phone, Cross, Shield, LocateFixed, Info, ChevronRight,
} from 'lucide-react';
import { FALLBACK_CENTER } from '../App.jsx';
import { haversineKm } from '../geo.js';
import { telHref, awayLabel } from '../emergency.js';
import { apiUrl } from '../apiBase.js';

// Public national numbers plus the provincial disaster office. Nothing local is
// guessed: nearby stations come from the live lookup.
const HOTLINES = [
  { name: 'Philippine Red Cross', number: '143', note: 'Ambulance and first aid' },
  { name: 'Pangasinan PDRRMO', number: '(075) 542-6802', note: 'Provincial disaster response' },
];

function PlaceRow({ place, icon:Icon, openDirections }){
  return (
    <button type="button" className="emg-place" data-testid="emg-place" onClick={() => openDirections?.(place)}>
      <Icon size={17} className="emg-place-ico"/>
      <span className="emg-place-main">
        <b>{place.name}</b>
        <span>{place.address || 'Pangasinan'}</span>
        {place.km != null && <span className="emg-place-dist">{awayLabel(place.km)}</span>}
      </span>
      <span className="emg-go"><ChevronRight size={15}/></span>
    </button>
  );
}

export default function Emergency({ coords, pop, showToast, openDirections, requestFix }){
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  // Value compare like MapTab: reference equality breaks when the caller
  // passes a fresh fallback object (tests, another screen), and on a safety
  // screen that would silently share fabricated coordinates.
  const hasFix = Boolean(
    coords
    && Number.isFinite(coords.lng)
    && Number.isFinite(coords.lat)
    && !(coords.lng === FALLBACK_CENTER.lng && coords.lat === FALLBACK_CENTER.lat)
  );
  // Only a real fix travels: the fallback centre must never be sent as "where
  // the traveler is", or the nearest clinic/station would be the wrong one.
  const at = hasFix ? `${Number(coords.lng).toFixed(3)},${Number(coords.lat).toFixed(3)}` : '';
  useEffect(() => {
    setData(null);
    setFailed(false);
    if (!at) return undefined;
    let alive = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    fetch(apiUrl(`/api/emergency?proximity=${encodeURIComponent(at)}`), { signal: ctrl.signal })
      .then(r => { if (!r.ok) throw new Error('lookup failed'); return r.json(); })
      .then(d => { if (alive) setData(d); })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => clearTimeout(timer));
    return () => { alive = false; clearTimeout(timer); ctrl.abort(); };
  }, [at, retryKey]);

  async function shareLocation(){
    if (!hasFix) { showToast('Turn on location access to share your spot', 'error'); return; }
    const url = `https://www.google.com/maps?q=${coords.lat},${coords.lng}`;
    try {
      if (navigator.share) { await navigator.share({ title:'My location', text:'I need help here.', url }); return; }
      await navigator.clipboard.writeText(url);
      showToast('Location link copied');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      showToast('Could not share your location', 'error');
    }
  }

  // Nearest first, time-critical on a safety screen. Null distances go last.
  const withKm = list => (list || []).map(p => ({
    ...p,
    km: at ? haversineKm(coords.lng, coords.lat, p.lng, p.lat) : null,
  })).sort((a, b) => (a.km == null && b.km == null ? 0 : a.km == null ? 1 : b.km == null ? -1 : a.km - b.km));
  const hospitals = withKm(data && data.hospitals);
  const police = withKm(data && data.police);

  return (
    <main data-testid="emergency-page" style={{ flex:1, overflowY:'auto' }}>
      <div className="pane" style={{ paddingTop:16, paddingBottom:36 }}>
        <button className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back"><ArrowLeft size={18}/></button>

        <h1 style={{ margin:'16px 0 0', fontSize:27, letterSpacing:'-.8px' }}>Emergency</h1>
        <p style={{ margin:'2px 0 0', fontSize:12.5, color:'var(--muted-ink)' }}>
          {hasFix ? 'Your live location' : 'Pangasinan'} • 24/7 help
        </p>

        <a className="emg-dial" data-testid="emergency-call" href="tel:911">
          <span className="emg-dial-ico"><Phone size={21}/></span>
          <span className="emg-dial-text">
            <b>Call 911</b>
            <span>National emergency hotline</span>
          </span>
        </a>
        <p className="emg-fine">Free from any phone, day or night.</p>

        <button type="button" className="emg-share" onClick={shareLocation}>
          <LocateFixed size={15}/> Share my location
        </button>
        {hasFix && (
          <p
            className="emg-note"
            data-testid="emg-coords"
            style={{ fontVariantNumeric:'tabular-nums', letterSpacing:'.02em' }}
          >
            Your coordinates: {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
          </p>
        )}
        {!hasFix && (
          <>
            <p className="emg-note">Location is off. Turn on location to load nearby hospitals and police.</p>
            <button
              type="button"
              className="emg-share"
              data-testid="emg-request-fix"
              onClick={() => requestFix?.()}
            >
              <LocateFixed size={15}/> Use my location
            </button>
          </>
        )}

        <section>
          <h2 className="emg-h">Hotlines</h2>
          <div className="emg-lines">
            {HOTLINES.map(h => (
              <a key={h.number} className="emg-line" href={telHref(h.number)}>
                <span className="emg-line-main">
                  <b>{h.name}</b>
                  <span>{h.note}</span>
                </span>
                <span className="emg-line-num">{h.number}</span>
              </a>
            ))}
          </div>
        </section>

        <section>
          <h2 className="emg-h">Hospitals near you</h2>
          {at && !data && !failed && <p className="shimmer" style={{ fontSize:13, margin:0 }}>Finding the closest hospitals...</p>}
          {data && !hospitals.length && <p className="emg-note">No hospitals listed nearby.</p>}
          <div className="emg-places">
            {hospitals.map((h, i) => <PlaceRow key={h.id || `${h.name}-${i}`} place={h} icon={Cross} openDirections={openDirections}/>)}
          </div>
        </section>

        <section>
          <h2 className="emg-h">Police near you</h2>
          {at && !data && !failed && <p className="shimmer" style={{ fontSize:13, margin:0 }}>Finding the closest stations...</p>}
          {data && !police.length && <p className="emg-note">No police stations listed nearby.</p>}
          <div className="emg-places">
            {police.map((p, i) => <PlaceRow key={p.id || `${p.name}-${i}`} place={p} icon={Shield} openDirections={openDirections}/>)}
          </div>
        </section>

        {failed && (
          <div className="emg-note" style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
            <span style={{ display:'inline-flex', alignItems:'center', gap:6 }}>
              <Info size={13}/> Live lookup is unavailable. The hotlines above still work.
            </span>
            <button
              type="button"
              data-testid="emg-retry"
              onClick={() => setRetryKey(k => k + 1)}
              style={{ background:'none', border:'1px solid #CBD5E1', borderRadius:999, padding:'5px 12px', fontSize:12, fontWeight:600, color:'var(--ink)', cursor:'pointer' }}
            >
              Retry
            </button>
          </div>
        )}
        <p className="emg-note" style={{ marginTop:18 }}>
          Save these before you travel; signal drops along the coast and inside the caves.
        </p>
      </div>
    </main>
  );
}
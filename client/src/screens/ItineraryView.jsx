import { useEffect, useState } from 'react';
import { ArrowLeft, Check, CalendarDays, Pencil, MapPin, CloudSun, Car, Ticket, Navigation } from 'lucide-react';
import { useAuth } from '../AuthContext.jsx';
import { savePlan } from '../store.js';
import { sessionSet } from '../sessionCache.js';
import { driveMinutes, haversineKm } from '../geo.js';
import { PrimaryBtn, PhotoPlaceholder } from '../ui.jsx';
import { placeImage, mapboxToken } from '../staticMap.js';
import { apiUrl } from '../apiBase.js';

function toDateInput(value){
  if (!value) return '';
  const s = String(value).trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (m) return m[1];
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

export default function ItineraryView({ plan, coords, pop, push, showToast, openDirections }){
  const { user } = useAuth();
  const p = plan || {};
  const stops = p.schedule || [];
  const favBy = p.favBy || {};
  const token = mapboxToken();
  const [planId, setPlanId] = useState(p.id || null);
  const [saved, setSaved] = useState(Boolean(p.saved || p.id));
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(p.title || 'My Day Trip');
  const [startsAt, setStartsAt] = useState(() => toDateInput(p.starts_at));
  const [weather, setWeather] = useState(null);

  useEffect(() => {
    setPlanId(plan?.id || null);
    setSaved(Boolean(plan?.saved || plan?.id));
    setTitle(plan?.title || 'My Day Trip');
    setStartsAt(toDateInput(plan?.starts_at));
    setEditing(false);
  }, [plan]);

  useEffect(() => {
    if (!Number.isFinite(coords?.lng) || !Number.isFinite(coords?.lat)) return;
    let alive = true;
    const ctrl = new AbortController();
    fetch(apiUrl(`/api/weather?lng=${coords.lng}&lat=${coords.lat}`), { signal: ctrl.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(w => {
        if (alive && w && typeof w.tempC === 'number') {
          setWeather(w);
          sessionSet('lakbai.wx', w);
        }
      })
      .catch(() => { /* weather is a bonus card; hidden gracefully */ });
    return () => { alive = false; ctrl.abort(); };
  }, [coords?.lng, coords?.lat]);

  // Derive the header town from the stops so a Bayambang plan does not read
  // "Bolinao, Pangasinan" whatever the model called it.
  const cityLabel = (() => {
    const counts = {};
    for (const s of stops){
      const town = (favBy[s.name] && favBy[s.name].town) || s.hint || s.town;
      if (town) counts[String(town).replace(/,.*$/, '').trim()] = (counts[String(town).replace(/,.*$/, '').trim()] || 0) + 1;
    }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return top && top[0] ? `${top[0]}, Pangasinan` : 'Pangasinan';
  })();

  async function saveItinerary(){
    // In-flight guard: a double-tap on a slow network used to insert twice.
    if (saving || saved) return;
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      showToast('Please enter a title for your itinerary', 'error');
      return;
    }
    setSaving(true);
    const schedule = stops.map(s => {
      const fav = favBy[s.name];
      return {
        ...s,
        photo: s.photo || fav?.photo || (Array.isArray(fav?.photos) ? fav.photos[0] : null) || null,
        lng: s.lng ?? fav?.lng ?? null,
        lat: s.lat ?? fav?.lat ?? null,
        town: s.town || fav?.town || s.hint || '',
      };
    });
    let res;
    try { res = await savePlan(user, { id: planId, title: cleanTitle, schedule, starts_at: startsAt || null }); }
    catch (e) { res = { error: String(e?.message || e) }; }
    finally { setSaving(false); }
    // Keep the local planId even when cloud insert fails so retries update the
    // existing local row instead of creating duplicates.
    if (res?.data?.id) setPlanId(res.data.id);
    if (res.error){
      showToast('Could not save - try again', 'error', res.error);
      return;
    }
    setTitle(cleanTitle);
    setSaved(true);
    showToast(res.queued ? 'Saved on this device - it will sync when you sign in' : 'Itinerary Saved - You can view saved itineraries under Profile Tab named Saved Itineraries', 'ok');
  }

  return (
    <main style={{ flex:1, overflowY:'auto' }}>
      <div className="pane" style={{ display:'flex', justifyContent:'space-between', alignItems:'center', paddingTop:16 }}>
        <button className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back"><ArrowLeft size={18}/></button>
        <button
          type="button"
          data-testid="save-plan"
          aria-pressed={Boolean(saved)}
          disabled={saving}
          className={'chip' + (saved ? ' active' : '')}
          style={{ opacity: saving ? .65 : 1 }}
          onClick={saved || saving ? undefined : saveItinerary}
        >
          {saving ? 'Saving...' : saved ? <span style={{ display:'inline-flex', alignItems:'center', gap:5 }}><Check size={14}/> Saved</span> : 'Save Itinerary'}
        </button>
      </div>

      <div className="pane" style={{ marginTop:14 }}>
        <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
          <span className="chip" style={{ fontSize:10.5, padding:'3px 10px', display:'inline-flex', alignItems:'center', gap:5 }}>
            <CalendarDays size={12}/> Day 1
          </span>
          <label style={{ display:'inline-flex', alignItems:'center', gap:5, fontSize:11.5, color:'var(--muted-ink)' }}>
            <span>Trip date</span>
            <input
              type="date"
              data-testid="plan-date-input"
              aria-label="Trip date"
              value={startsAt}
              disabled={saving}
              onChange={e => { setStartsAt(e.target.value); setSaved(false); }}
              style={{ fontSize:11.5, padding:'3px 8px', borderRadius:999, border:'1px solid #CBD5E1', background:'#fff', color:'var(--ink)', width:'auto' }}
            />
          </label>
        </div>
        {editing ? (
          <input
            data-testid="plan-title-input"
            value={title}
            autoFocus
            onChange={e => { setTitle(e.target.value); setSaved(false); }}
            onBlur={() => setEditing(false)}
            onKeyDown={e => { if (e.key === 'Enter') setEditing(false); }}
            style={{ marginTop:8, maxWidth:320 }}
          />
        ) : (
          <h1 style={{ margin:'8px 0 0', fontSize:25, letterSpacing:'-.7px', display:'flex', alignItems:'center', gap:6 }} data-testid="plan-title">
            {title}
            <button data-testid="edit-title" onClick={() => setEditing(true)} aria-label="Edit title" style={{ background:'none', border:'none', padding:4, color:'var(--muted-ink)', display:'grid', placeItems:'center' }}><Pencil size={15}/></button>
          </h1>
        )}
        <p style={{ color:'var(--muted-ink)', fontSize:12.5, marginTop:4, display:'flex', alignItems:'center', gap:5 }}>
          <MapPin size={13}/> {cityLabel} · 1 Day × {stops.length} {stops.length === 1 ? 'Stop' : 'Stops'}
        </p>
        {weather && (
          <div className="soft-card" style={{ marginTop:10, borderRadius:14 }}>
            <span style={{ width:34, height:34, minWidth:34, borderRadius:11, background:'#fff', color:'var(--primary)', display:'grid', placeItems:'center' }}><CloudSun size={18}/></span>
            <span style={{ fontSize:12.5 }}><b>{weather.tempC}°C</b> · {weather.condition} - a good day for this route.</span>
          </div>
        )}
      </div>

      <div className="pane" style={{ display:'grid', gap:12, marginTop:16 }}>
        {stops.map((s, i) => {
          const prev = stops[i - 1];
          const prevFav = prev && favBy[prev.name];
          const mineFav = favBy[s.name];
          const km = prevFav && prevFav.lng != null && mineFav && mineFav.lng != null ? haversineKm(prevFav.lng, prevFav.lat, mineFav.lng, mineFav.lat) : null;
          // The server decides the drive leg so every stop on a generated plan
          // shows it, not just the ones that happen to be saved. Older saved
          // plans carry no leg, so fall back to the two saved pins.
          const drive = Number.isFinite(s.legMinutes) ? s.legMinutes : (km != null ? driveMinutes(km) : null);
          const img = placeImage(mineFav || s, token);
          const placeObj = {
            ...(mineFav || {}),
            ...s,
            id: s.placeId || mineFav?.id || mineFav?.place_id || s.id || s.name,
            name: s.name,
            lng: s.lng ?? mineFav?.lng ?? null,
            lat: s.lat ?? mineFav?.lat ?? null,
            photo: s.photo || mineFav?.photo || (Array.isArray(mineFav?.photos) ? mineFav.photos[0] : null) || null,
            town: s.town || mineFav?.town || s.hint || '',
          };
          const openStop = () => push?.({ name:'detail', place: placeObj });
          return (
            <article
              key={s.placeId || s.name || i}
              data-testid="itin-row"
              role="button"
              tabIndex={0}
              onClick={openStop}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openStop(); } }}
              style={{ border:'1px solid #EDF1F7', borderRadius:18, background:'#fff', overflow:'hidden', cursor:'pointer' }}
            >
              <div style={{ position:'relative', height:120 }}>
                {img
                  ? <img src={img} alt={s.name} onError={e => { e.currentTarget.style.display='none'; }} style={{ width:'100%', height:'100%', objectFit:'cover' }}/>
                  : <PhotoPlaceholder size={26}/>}
                <span style={{ position:'absolute', left:10, top:10, background:'rgba(255,255,255,.94)', borderRadius:10, padding:'3px 10px', fontWeight:800, fontSize:12, color:'var(--ink)' }}>{String(i + 1).padStart(2, '0')}</span>
                <div style={{ position:'absolute', left:10, bottom:10, display:'flex', gap:6 }}>
                  {Array.isArray(p.inputNames) && p.inputNames.length > 0 && !p.inputNames.includes(s.name) && (
                    <span className="chip" style={{ fontSize:10, padding:'3px 9px', background:'var(--primary)', color:'#fff', border:'none', display:'inline-flex', alignItems:'center', gap:4 }}><Check size={11}/> Added</span>
                  )}
                  {s.arrive && s.depart && <span className="chip" style={{ fontSize:10, padding:'3px 9px', background:'rgba(15,23,42,.7)', color:'#fff', border:'none' }}>{s.arrive} – {s.depart}</span>}
                </div>
              </div>
              <div style={{ padding:'10px 12px 12px' }}>
                <b style={{ fontSize:14 }}>{s.name}</b>
                <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginTop:5, alignItems:'center' }}>
                  {drive && <span className="chip" style={{ fontSize:11, padding:'3px 10px', display:'inline-flex', alignItems:'center', gap:4 }}><Car size={12}/> {drive} min drive</span>}
                  {s.fees && <span className="chip" style={{ fontSize:11, padding:'3px 10px', display:'inline-flex', alignItems:'center', gap:4 }}><Ticket size={12}/> {s.fees}</span>}
                  {openDirections && placeObj.lng != null && placeObj.lat != null && (
                    <button
                      type="button"
                      data-testid="stop-directions"
                      className="chip"
                      onClick={e => { e.stopPropagation(); openDirections(placeObj); }}
                      style={{ fontSize:11, padding:'3px 10px', display:'inline-flex', alignItems:'center', gap:4, color:'var(--primary)' }}
                    >
                      <Navigation size={12}/> Directions
                    </button>
                  )}
                </div>
                {(s.activities || []).length > 0 && <p style={{ fontSize:12, color:'var(--muted-ink)', margin:'7px 0 0' }}>{s.activities.join(' · ')}</p>}
              </div>
            </article>
          );
        })}
        {!stops.length && <p style={{ color:'var(--muted-ink)' }}>No stops in this plan.</p>}
      </div>

      {!saved && (
        <div className="pane" style={{ marginTop:16, paddingBottom:24 }} data-testid="save-footer">
          <PrimaryBtn disabled={saving} onClick={saveItinerary}>{saving ? 'Saving...' : 'Save Itinerary'}</PrimaryBtn>
        </div>
      )}
    </main>
  );
}

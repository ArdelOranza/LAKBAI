import { useEffect, useState } from 'react';
import { MapPin, Compass, Plus, X, Image as ImageIcon } from 'lucide-react';
import { listFavorites, removeFavorite, saveFavorite, flushOutbox } from '../store.js';
import { useAuth } from '../AuthContext.jsx';
import { recommend, itineraryFromSaved } from '../api.js';
import { readLocalPrefs } from '../prefs.js';
import { sessionGet, sessionSet } from '../sessionCache.js';
import { haversineKm, formatDistance, timeHint, proximityOf } from '../geo.js';
import { PrimaryBtn } from '../ui.jsx';
import { placeImage, mapboxToken } from '../staticMap.js';
import Logo from '../logo.jsx';

function hydrateSavedPlace(row){
  const base = { ...row, id: row.place_id };
  try {
    const raw = globalThis.localStorage?.getItem('lakbai.catalogue');
    if (!raw) return base;
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return base;
    const match = list.find(p => p && (
      (row.place_id != null && p.id === row.place_id)
      || (row.name && p.name && String(p.name).toLowerCase() === String(row.name).toLowerCase())
    ));
    if (match) {
      return {
        ...match,
        ...base,
        id: row.place_id,
        categories: (match.categories && match.categories.length) ? match.categories : (row.categories || []),
        photo: base.photo || match.photo || null,
      };
    }
  } catch { /* ignore invalid cache JSON */ }
  return base;
}

export default function SavedTab({ coords, hasFix = true, requestFix, push, showToast }){
  const { user } = useAuth();
  const [rows, setRows] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [suggs, setSuggs] = useState(sessionGet('lakbai.rec.sugg') || []);
  const [busyGen, setBusyGen] = useState(false);
  const [busyAll, setBusyAll] = useState(false);
  const [savingIds, setSavingIds] = useState({});

  useEffect(() => {
    let alive = true;
    setLoadError('');
    (async () => {
      try {
        if (typeof flushOutbox === 'function') await flushOutbox(user);
      } catch { /* keep queue for next retry */ }
      try {
        const res = await listFavorites(user);
        if (!alive) return;
        if (res && res.error && user) {
          setLoadError(typeof res.error === 'string' ? res.error : (res.error.message || 'Could not load saved places.'));
          setRows([]);
        } else {
          setRows((res && res.data) || []);
        }
      } catch (e) {
        if (alive) {
          setLoadError(e && e.message ? e.message : 'Could not load saved places.');
          setRows([]);
        }
      }
    })();
    if (!suggs.length) {
      recommend('hidden gems attractions near me', proximityOf(coords, hasFix), readLocalPrefs(user))
        .then(out => {
          if (!alive) return;
          const ps = (out.places || []).slice(0, 4);
          setSuggs(ps);
          sessionSet('lakbai.rec.sugg', ps);
        })
        .catch(() => { /* suggestions are optional */ });
    }
    return () => { alive = false; };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const unsavedSuggs = suggs.filter(s => !rows.some(r => r.place_id === s.id));

  async function remove(row){
    if (!user) { showToast('Sign in to save', 'error'); return; }
    setRows(r => r.filter(x => x.place_id !== row.place_id)); // optimistic
    const res = await removeFavorite(user, row.place_id);
    if (res?.error && res?.queued) {
      showToast('Could not sync removal yet, will retry when online', 'error', res.error);
    } else if (res?.error) {
      showToast(typeof res.error === 'string' ? res.error : 'Could not remove place', 'error', res.error);
      queueRestore(row);
    } else if (res?.queued) {
      showToast('Removed (will sync when online)');
    } else {
      showToast('Removed from Saved');
    }
  }
  function queueRestore(row){ setRows(r => [row, ...r]); }
  // One tap saves every suggestion. The button stays disabled until the queue
  // drains, so a double-tap cannot fire the same saves twice.
  async function addAll(){
    if (busyAll) return;
    if (!user) { showToast('Sign in to save', 'error'); return; }
    const pending = suggs.filter(x => !rows.some(r => r.place_id === x.id));
    if (!pending.length) return;
    setBusyAll(true);
    let added = 0;
    let failed = 0;
    try {
      for (const s of pending) {
        const ok = await saveToSaved(s, { silent: true });
        if (ok) added += 1;
        else failed += 1;
      }
      if (added > 0 && failed === 0) {
        showToast(added === 1 ? 'Added 1 place to Saved' : `Added ${added} places to Saved`);
      } else if (added > 0 && failed > 0) {
        showToast(`Added ${added} of ${pending.length} places`, 'error');
      } else if (failed > 0) {
        showToast('Could not save suggestions', 'error');
      }
    } finally {
      setBusyAll(false);
    }
  }
  function suggestionLabels(row){ // hint pill from category + sunset clock (no festival data on favorites)
    const cat = (row.categories || [])[0] || 'Place';
    // No sunset string is available here; don't render a dangling "Optimal
    // sunset: " chip. Only the category-based dinner hint is shown.
    if (/beach|coastal|island/i.test(cat)) return 'Best at sunset';
    return timeHint(cat, '');
  }
  async function generate(){
    if (!rows.length) { showToast('Save a few places first', 'error'); return; }
    // Only a real GPS fix can anchor the 50 km radius. `hasFix` is computed from
    // the fallback centre in App, so a fix without an accuracy field still
    // counts; the old accuracy check silently blocked real users.
    if (!hasFix) {
      requestFix?.();
      showToast('Turn on location to build a route within 50 km of you', 'error');
      return;
    }
    setBusyGen(true);
    try {
      const names = rows.map(r => r.name);
      const plan = await itineraryFromSaved(names, 8, 9, `${coords.lng},${coords.lat}`);
      plan.inputNames = names;
      plan.favBy = Object.fromEntries(rows.filter(r => r.lng != null || r.photo).map(r => [r.name, { lng:r.lng, lat:r.lat, photo:r.photo || null }]));
      push({ name:'itinerary', plan });
    } catch (e) {
      showToast('Could not generate itinerary', 'error', e.message);
    } finally { setBusyGen(false); }
  }
  function openDetail(row){
    push({ name:'detail', place: hydrateSavedPlace(row) });
  }
  return (
    <main className="screen" style={{ flex:1, overflowY:'auto' }}>
      <div className="pane" style={{ paddingTop:20 }}>
        <h1 style={{ margin:0 }}>Saved Trips</h1>
        <p style={{ color:'var(--muted-ink)', fontSize:14, marginTop:0 }}>Your bookmarked places, ready to build into a day.</p>
      </div>
      <div className="pane" data-testid="saved-list" style={{ display:'grid', gap:10, marginTop:10 }}>
        {loadError && <p data-testid="saved-error" style={{ color:'#DC2626', fontSize:14 }}>{loadError}</p>}
        {!loadError && !rows.length && <p style={{ color:'var(--muted-ink)', fontSize:14 }}>Nothing saved yet, tap Save to Trip or the heart on any place.</p>}
        {rows.map(row => { const savedThumb = placeImage(row, mapboxToken(), { width: 200, height: 200 }); return (
          <article
            key={row.place_id}
            data-testid="saved-row"
            role="button"
            tabIndex={0}
            style={{ display:'flex', gap:12, padding:12, border:'1px solid #EDF1F7', borderRadius:16, background:'#fff', cursor:'pointer', alignItems:'center' }}
            onClick={() => openDetail(row)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(row); } }}
          >
            <div className="thumb" style={{ width:72, height:72, minWidth:72 }}>
              {savedThumb ? <img src={savedThumb} alt={row.name} loading="lazy" onError={e => { e.currentTarget.style.display='none'; }} style={{ width:'100%', height:'100%', objectFit:'cover' }}/> : <ImageIcon size={22}/>}
            </div>
            <div style={{ flex:1, minWidth:0 }}>
              <b style={{ display:'block' }}>{row.name}</b>
              <p style={{ fontSize:12, color:'var(--muted-ink)', margin:'2px 0 0' }}>{(row.categories || [])[0] || 'Pangasinan'}</p>
              <div style={{ display:'flex', gap:6, marginTop:5, flexWrap:'wrap' }}>
                {hasFix && Number.isFinite(coords?.lng) && Number.isFinite(coords?.lat) && haversineKm(coords.lng, coords.lat, row.lng, row.lat) != null && <span style={{ display:'inline-flex', alignItems:'center', gap:4, fontSize:11.5, color:'var(--muted-ink)' }}><MapPin size={12}/> {formatDistance(haversineKm(coords.lng, coords.lat, row.lng, row.lat))}</span>}
                {suggestionLabels(row) && row.name && <span style={{ display:'inline-flex', alignItems:'center', gap:4, fontSize:11.5, color:'var(--primary)' }}><Compass size={12}/> {suggestionLabels(row)}</span>}
              </div>
            </div>
            <button data-testid="remove-fav" aria-label="Remove" onClick={e => { e.stopPropagation(); remove(row); }} onKeyDown={e => e.stopPropagation()} style={{ flex:'0 0 34px', width:34, height:34, borderRadius:'50%', border:'1px solid #EDF1F7', background:'#fff', display:'grid', placeItems:'center', padding:0, color:'var(--muted-ink)' }}><X size={15}/></button>
          </article>
        ); })}
      </div>
      {unsavedSuggs.length > 0 && (
        <div className="pane" style={{ marginTop:18 }}>
          <h2 style={{ margin:'0 0 8px' }}>LakbAI Suggestions</h2>
          <div data-testid="suggestions" style={{ display:'grid', gap:8 }}>
            {unsavedSuggs.map(s => {
              const isSaving = Boolean(savingIds[s.id]);
              return (
                <div key={s.id} style={{ display:'flex', alignItems:'center', gap:10, border:'1px solid #EDF1F7', borderRadius:14, padding:'10px 12px', background:'#F7F9FC' }}>
                  <div style={{ flex:1, minWidth:0 }}>
                    <b style={{ fontSize:13 }}>{s.name}</b>
                    <p style={{ fontSize:11, color:'var(--muted-ink)', margin:0 }}>{s.hint || 'Pangasinan'}</p>
                  </div>
                  <button data-testid="add-sugg" className="chip" disabled={busyAll || isSaving} style={{ fontSize:12, padding:'6px 12px', display:'inline-flex', alignItems:'center', gap:4, opacity: (busyAll || isSaving) ? .6 : 1 }} onClick={async () => { await saveToSaved(s); }}><Plus size={13}/> {isSaving ? 'Adding...' : 'Add'}</button>
                </div>
              );
            })}
            <button data-testid="add-all-sugg" className="chip" disabled={busyAll} style={{ justifySelf:'start', fontSize:12, padding:'6px 12px', display:'inline-flex', alignItems:'center', gap:4, opacity: busyAll ? .6 : 1 }} onClick={addAll}><Plus size={13}/> {busyAll ? 'Adding...' : 'Add All'}</button>
          </div>
        </div>
      )}
      <div className="pane" style={{ marginTop:18 }}>
        <div data-testid="generate-itinerary"><PrimaryBtn disabled={busyGen || !rows.length} onClick={generate}><span className="brand-tile" style={{ width:20, height:20, minWidth:20, borderRadius:6, background:'#fff' }}><Logo size={14}/></span> {busyGen ? 'Sequencing stops…' : 'Generate Smart Itinerary'}</PrimaryBtn></div>
        <p style={{ fontSize:11, color:'var(--muted-ink)', textAlign:'center', marginTop:8 }}>LakbAI will automatically sequence stops by distance and sunset timing.</p>
      </div>
    </main>
  );
  async function saveToSaved(place, { silent = false } = {}){
    if (!user) { if (!silent) showToast('Sign in to save', 'error'); return false; }
    if (savingIds[place.id]) return false;
    setSavingIds(prev => ({ ...prev, [place.id]: true }));
    try {
      const res = await saveFavorite(user, place);
      if (res?.error) {
        if (!silent) showToast(typeof res.error === 'string' ? res.error : 'Could not save place', 'error', res.error);
        return false;
      }
      setRows(r => r.some(x => x.place_id === place.id) ? r : [
        { place_id:place.id, name:place.name, lng:place.lng, lat:place.lat, photo:place.photo || null, categories:place.categories || [] },
        ...r,
      ]);
      if (!silent) showToast('Added to Saved');
      return true;
    } catch (e) {
      if (!silent) showToast(e && e.message ? e.message : 'Could not save place', 'error');
      return false;
    } finally {
      setSavingIds(prev => { const next = { ...prev }; delete next[place.id]; return next; });
    }
  }
}

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { TAGS, toggleTag, readLocalPrefs, savePrefs, loadPrefs } from '../prefs.js';
import { useAuth } from '../AuthContext.jsx';
import Logo from '../logo.jsx';

export default function Preferences({ onContinue, onBack, showToast }){
  const { user } = useAuth();
  const [picked, setPicked] = useState(() => readLocalPrefs(user));
  const [hydrated, setHydrated] = useState(() => !user);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const dirtyRef = useRef(false);

  // Hydrate from the cloud profile on open so a fresh device never wipes cloud
  // preferences, while dirtyRef prevents a slow response from overwriting edits.
  useEffect(() => {
    dirtyRef.current = false;
    setPicked(readLocalPrefs(user));
    if (!user) { setHydrated(true); return undefined; }
    let alive = true;
    setHydrated(false);
    loadPrefs(user)
      .then(p => {
        if (!alive) return;
        if (!dirtyRef.current && Array.isArray(p?.preferences)) setPicked(p.preferences);
        setHydrated(true);
      })
      .catch(() => { if (alive) setHydrated(true); });
    return () => { alive = false; };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cross-tab sync: another tab changing prefs updates this open editor.
  useEffect(() => {
    const userKey = user?.id ? `lakbai.prefs:${user.id}` : 'lakbai.prefs';
    const onStorage = e => {
      if (e.key !== null && e.key !== userKey && e.key !== 'lakbai.prefs') return;
      if (!dirtyRef.current) setPicked(readLocalPrefs(user));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function done(){
    if (busy || !hydrated) return;
    setBusy(true);
    setErr(null);
    let res;
    try{
      res = await savePrefs(user, picked);
    }catch(e){
      res = { error: String(e?.message || e || 'Could not save preferences') };
    }finally{
      setBusy(false);
    }
    if (res?.error){
      if (showToast) showToast('Could not save preferences', 'error', res.error);
      else setErr(res.error);
      if (onBack) return;
    }
    onContinue(picked);
  }
  return (
    <main style={{ flex:1, overflowY:'auto' }}>
      <div className="pane" style={{ paddingTop:16 }}>
        {onBack && <button className="icon-btn" data-testid="back-btn" onClick={onBack} aria-label="Back"><ArrowLeft size={18}/></button>}
        <h1 style={{ marginTop:onBack ? 22 : 34, fontSize:28, letterSpacing:'-.8px', lineHeight:1.2 }}>Let’s personalize your trip.</h1>
        <p style={{ color:'var(--muted-ink)', fontSize:13.5, marginTop:2 }}>Please select the interests you want to explore.</p>

        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', margin:'22px 0 8px' }}>
          <b style={{ fontSize:11, letterSpacing:.9, color:'var(--muted-ink)' }}>YOUR TRAVEL VIBE</b>
          <span data-testid="pref-count" style={{ color:'var(--primary)', fontSize:12.5, fontWeight:600 }}>{picked.length} Selected</span>
        </div>

        <div className="pref-chips">
          {TAGS.map(t => {
            const on = picked.includes(t);
            return (
              <button key={t} type="button" className={'pref-chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => { dirtyRef.current = true; setErr(null); setPicked(c => toggleTag(c, t)); }}>
                {t}{on && <Check size={14}/>}
              </button>
            );
          })}
        </div>

        <div className="soft-card" style={{ marginTop:28 }}>
          <span className="brand-tile" style={{ width:36, height:36, minWidth:36, borderRadius:12 }}><Logo size={20}/></span>
          <span>
            <b style={{ color:'var(--primary)', fontSize:13.5 }}>AI Recommendation Style</b>
            <p style={{ fontSize:12, color:'var(--muted-ink)', margin:'3px 0 0', lineHeight:1.45 }}>LakbAI curates destinations matching your selected tags with real-time transit routes</p>
          </span>
        </div>

        {err && <p data-testid="prefs-error" style={{ color:'var(--accent)', fontSize:13, margin:'14px 0 0' }}>{err}</p>}

        <div style={{ marginTop:26, paddingBottom:28 }}>
          <button data-testid="continue-btn" className="primary-btn" disabled={busy || !hydrated} onClick={done}>
            {busy ? 'Saving…' : 'Save Preferences'} <ArrowRight size={17}/>
          </button>
        </div>
      </div>
    </main>
  );
}

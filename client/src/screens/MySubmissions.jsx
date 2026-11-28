import { useEffect, useState } from 'react';
import { ArrowLeft, Check, MapPin } from 'lucide-react';
import { useAuth } from '../AuthContext.jsx';
import { listMySubmissions, withdrawSubmission } from '../store.js';
import { statusLabel, canWithdraw } from '../placeSubmission.js';

const PILL = {
  pending: { background:'#EFF6FF', color:'var(--primary)' },
  live: { background:'#fff', color:'var(--ink)', border:'1px solid #EDF1F7' },
  rejected: { background:'#fff', color:'var(--muted-ink)', border:'1px solid #EDF1F7' },
};

function when(value){
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' });
}

/** What the traveller has sent us, and what happened to it. */
export default function MySubmissions({ pop, showToast, setTab }){
  const { user } = useAuth();
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [confirmId, setConfirmId] = useState(null);
  const [busyIds, setBusyIds] = useState(() => new Set());

  useEffect(() => {
    let alive = true;
    setRows(null);
    setFailed(false);
    listMySubmissions(user)
      .then(data => {
        if (!alive) return;
        if (data && !Array.isArray(data) && data.error) { setFailed(true); return; }
        setRows(Array.isArray(data) ? data : []);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [user?.id, retryKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function withdraw(id){
    setConfirmId(null);
    setBusyIds(prev => { const next = new Set(prev); next.add(id); return next; });
    try {
      const res = await withdrawSubmission(user, id);
      if (res?.error) { showToast('Could not withdraw', 'error', res.error); return; }
      setRows(rs => (rs || []).filter(r => r.id !== id));
      showToast('Submission withdrawn');
    } catch (err) {
      showToast('Could not withdraw', 'error', err?.message);
    } finally {
      setBusyIds(prev => { const next = new Set(prev); next.delete(id); return next; });
    }
  }

  return (
    <main style={{ flex:1, overflowY:'auto' }}>
      <div className="pane" style={{ paddingTop:16, paddingBottom:32 }}>
        <button className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back"><ArrowLeft size={18}/></button>
        <h1 style={{ marginTop:20, fontSize:27, letterSpacing:'-.8px' }}>My submissions</h1>
        <p style={{ margin:'4px 0 0', fontSize:13, color:'var(--muted-ink)' }}>Places you suggested. An editor reviews each one before it appears on the map.</p>

        <div data-testid="my-submissions-list" style={{ display:'grid', gap:12, marginTop:16 }}>
          {rows === null && !failed && (
            <div data-testid="my-submissions-loading" style={{ display:'grid', gap:12 }}>
              <div className="shimmer" style={{ height:74, borderRadius:16 }}/>
              <div className="shimmer" style={{ height:74, borderRadius:16 }}/>
            </div>
          )}
          {failed && (
            <div data-testid="my-submissions-error" style={{ border:'1px solid #EDF1F7', borderRadius:16, background:'#fff', padding:16 }}>
              <p style={{ margin:0, fontSize:13.5, color:'var(--muted-ink)' }}>Could not load your submissions. Check your connection and try again.</p>
              <button
                type="button"
                data-testid="my-submissions-retry"
                onClick={() => setRetryKey(k => k + 1)}
                style={{ marginTop:12, background:'none', border:'1px solid #CBD5E1', borderRadius:999, padding:'6px 14px', fontSize:12.5, fontWeight:600, color:'var(--ink)', cursor:'pointer' }}
              >Retry</button>
            </div>
          )}
          {!failed && rows && !rows.length && (
            <div data-testid="my-submissions-empty" style={{ color:'var(--muted-ink)', fontSize:14, lineHeight:1.55 }}>
              <p style={{ margin:0 }}>Nothing submitted yet. Spotted a place we're missing? Add it from the map.</p>
              <button
                type="button"
                data-testid="my-submissions-add"
                className="primary-btn"
                style={{ marginTop:14 }}
                onClick={() => setTab?.('map')}
              >Add a place on the map</button>
            </div>
          )}
          {!failed && (rows || []).map(r => {
            const s = statusLabel(r.status);
            const isBusy = busyIds.has(r.id);
            return (
              <article key={r.id} data-testid="submission-row" style={{ border:'1px solid #EDF1F7', borderRadius:16, background:'#fff', padding:13 }}>
                <div style={{ display:'flex', alignItems:'baseline', gap:8 }}>
                  <b style={{ flex:1, minWidth:0, fontSize:14.5, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{r.name}</b>
                  <span data-testid="submission-status" style={{ ...PILL[s.tone], borderRadius:999, padding:'3px 10px', fontSize:11, fontWeight:700, display:'inline-flex', alignItems:'center', gap:4, whiteSpace:'nowrap' }}>
                    {s.tone === 'live' && <Check size={11}/>}{s.text}
                  </span>
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:6, marginTop:5, fontSize:12, color:'var(--muted-ink)' }}>
                  <MapPin size={12}/>{r.town}{when(r.created_at) ? ` · ${when(r.created_at)}` : ''}
                </div>
                {r.status === 'rejected' && r.review_note && (
                  <p data-testid="submission-reason" style={{ margin:'8px 0 0', fontSize:12.5, color:'#475569', lineHeight:1.5 }}>{r.review_note}</p>
                )}
                {canWithdraw(r.status) && (
                  <div style={{ marginTop:9 }}>
                    {confirmId === r.id ? (
                      <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                        <button type="button" data-testid="confirm-withdraw" disabled={isBusy} onClick={() => withdraw(r.id)} style={{ background:'none', border:'none', padding:0, fontSize:12, fontWeight:700, color:'var(--accent)' }}>Confirm withdraw</button>
                        <button type="button" data-testid="cancel-withdraw" onClick={() => setConfirmId(null)} style={{ background:'none', border:'none', padding:0, fontSize:12, color:'var(--muted-ink)' }}>Cancel</button>
                      </div>
                    ) : (
                      <button type="button" data-testid="withdraw-submission" disabled={isBusy} onClick={() => setConfirmId(r.id)} style={{ background:'none', border:'none', padding:0, fontSize:12, fontWeight:600, color:'var(--muted-ink)' }}>
                        {isBusy ? 'Withdrawing...' : 'Withdraw'}
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </main>
  );
}

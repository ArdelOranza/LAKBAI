import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Plus, Mountain, Trash2 } from 'lucide-react';
import * as store from '../store.js';
import { useAuth } from '../AuthContext.jsx';
import { planStatus, matchesFilter, STATUS_FILTERS } from '../planStatus.js';
import { placeImage, mapboxToken } from '../staticMap.js';
import Logo from '../logo.jsx';

const STATUS_STYLE = {
  Upcoming: { background:'#E7F0FE', color:'#0066FF' },
  Active: { background:'#E7F0FE', color:'#0066FF' },
  Completed: { background:'#E8F7EE', color:'#15803D' },
};

function formatPlanDate(value){
  if (!value) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.0+)?(?:Z|\+00:00))?$/i.exec(String(value).trim());
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString([], { month:'short', day:'numeric' });
}

export default function Itineraries({ pop, push, setTab, showToast }){
  const { user } = useAuth();
  const [rows, setRows] = useState(null);
  const [filter, setFilter] = useState('all');
  const [confirmId, setConfirmId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  useEffect(() => {
    let alive = true;
    store.listPlans(user)
      .then(r => { if (alive) setRows(r.data || []); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (rows || []).filter(p => matchesFilter(planStatus(p.starts_at), filter));
  const token = mapboxToken();

  function generate(){
    // This screen is stacked above Saved; switching the tab alone is invisible
    // while Itineraries is still on top. Pop first, then land on Saved.
    pop();
    setTab('saved');
  }

  async function removePlan(id){
    if (busyId) return;
    setConfirmId(null);
    setBusyId(id);
    try {
      const res = await store.deletePlan?.(user, id);
      if (res?.error) {
        showToast?.('Could not delete plan', 'error', res.error);
        return;
      }
      setRows(rs => (rs || []).filter(p => p.id !== id));
      showToast?.('Plan deleted');
    } catch (e) {
      showToast?.('Could not delete plan', 'error', e?.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <main style={{ flex:1, overflowY:'auto' }}>
      <div className="pane" style={{ paddingTop:16, paddingBottom:24 }}>
        <button className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back"><ArrowLeft size={18}/></button>
        <h1 style={{ marginTop:20, fontSize:27, letterSpacing:'-.8px' }}>Saved Itineraries</h1>

        <div style={{ display:'flex', alignItems:'flex-end', justifyContent:'space-between', gap:10, marginTop:10 }}>
          <div>
            <p style={{ margin:0, fontSize:12, color:'var(--muted-ink)' }}>{rows ? rows.length : '-'} {rows && rows.length === 1 ? 'Saved Plan' : 'Saved Plans'}</p>
            <b style={{ fontSize:14 }}>Your Pangasinan Journeys</b>
          </div>
          <div className="seg">
            {STATUS_FILTERS.map(([label, k]) => (
              <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{label}</button>
            ))}
          </div>
        </div>

        <div data-testid="itineraries-list" style={{ display:'grid', gap:10, marginTop:16 }}>
          {rows && !shown.length && <p data-testid="no-plans" style={{ color:'var(--muted-ink)', fontSize:14 }}>No saved plans {filter !== 'all' ? 'in ' + filter : 'yet'}.</p>}
          {shown.map(p => {
            const status = planStatus(p.starts_at);
            const stops = (p.schedule || []).length;
            const dateLabel = formatPlanDate(p.starts_at);
            const thumb = p.photo || placeImage(p.schedule?.[0], token);
            return (
              <article key={p.id} data-testid="itinerary-row" onClick={() => push({ name:'itinerary', plan:p })} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); push({ name:'itinerary', plan:p }); } }} style={{ display:'flex', gap:12, alignItems:'center', border:'1px solid #EDF1F7', borderRadius:16, background:'#fff', padding:12, cursor:'pointer' }}>
                <div className="thumb" style={{ width:58, height:58, minWidth:58 }}>
                  {thumb ? <img src={thumb} alt={p.title} style={{ width:'100%', height:'100%', objectFit:'cover' }}/> : <Mountain size={22}/>}
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <b style={{ display:'block', fontSize:15 }}>{p.title}</b>
                  <p style={{ fontSize:12, color:'var(--muted-ink)', margin:'2px 0 0' }}>
                    {dateLabel ? dateLabel + ' • ' : ''}{stops} {stops === 1 ? 'Stop' : 'Stops'}
                  </p>
                  {status && (
                    <div style={{ display:'flex', alignItems:'center', gap:8, marginTop:5 }}>
                      <span style={{ fontSize:10.5, fontWeight:600, padding:'2px 9px', borderRadius:999, ...(STATUS_STYLE[status] || STATUS_STYLE.Upcoming) }}>{status}</span>
                    </div>
                  )}
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:6 }} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                  {confirmId === p.id ? (
                    <>
                      <button
                        type="button"
                        data-testid="confirm-delete-plan"
                        disabled={busyId === p.id}
                        onClick={() => removePlan(p.id)}
                        style={{ background:'none', border:'none', padding:'4px 6px', fontSize:11.5, color:'#DC2626', fontWeight:700, cursor:'pointer' }}
                      >
                        {busyId === p.id ? 'Deleting...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        data-testid="cancel-delete-plan"
                        disabled={busyId === p.id}
                        onClick={() => setConfirmId(null)}
                        style={{ background:'none', border:'none', padding:'4px 6px', fontSize:11.5, color:'var(--muted-ink)', cursor:'pointer' }}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="delete-plan"
                      aria-label="Delete plan"
                      disabled={busyId === p.id}
                      onClick={() => setConfirmId(p.id)}
                      style={{ background:'none', border:'none', padding:6, color:'var(--muted-ink)', display:'grid', placeItems:'center', cursor:'pointer' }}
                    >
                      <Trash2 size={15}/>
                    </button>
                  )}
                </div>
                <ChevronRight size={18} color="#94A3B8"/>
              </article>
            );
          })}
        </div>

        <div data-testid="generate-new" className="soft-card" style={{ marginTop:12, cursor:'pointer' }} onClick={generate} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); generate(); } }}>
          <span style={{ width:28, height:28, minWidth:28, borderRadius:'50%', background:'#fff', color:'var(--primary)', display:'grid', placeItems:'center' }}>
            <Plus size={16}/>
          </span>
          <b style={{ flex:1, color:'var(--primary)', fontSize:13.5 }}>Generate New AI Itinerary</b>
          <Logo size={19}/>
        </div>
      </div>
    </main>
  );
}

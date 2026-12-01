import { useEffect, useRef, useState } from 'react';
import { X, Check, MapPin, ImagePlus } from 'lucide-react';
import { Map } from '@/components/ui/map';
import { FALLBACK_CENTER } from '../App.jsx';
import { useAuth } from '../AuthContext.jsx';
import { PrimaryBtn, TextField } from '../ui.jsx';
import {
  CATEGORIES, TOWNS, NOTE_MAX, pointLabel, resolvePoint, continueHint, detailsComplete,
} from '../placeSubmission.js';
import { submitPlace, uploadSubmissionPhoto } from '../store.js';

const PREVIEW_ZOOM = 16;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const photoKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.round(Math.random() * 1e9)}`;

const LABEL = { display:'block', fontSize:12, fontWeight:600, margin:'14px 0 6px', color:'var(--ink)' };
const REQ = { color:'var(--accent)', marginLeft:2 };
const SELECT = {
  width:'100%', boxSizing:'border-box', padding:'12px 14px', borderRadius:14,
  border:'1px solid #E2E8F0', background:'#F8FAFC', fontSize:16, color:'var(--ink)',
};
const BLANK_DRAFT = { name:'', category:null, town:'', barangay:'', hours:'', price:'', note:'' };

/**
 * Two-step sheet: put a pin, then say what it is. A submission is only ever a
 * traveller's own proposed place; it stays `pending` until an editor approves
 * it, so nothing here draws a pin on the map or claims the place is live.
 */
export default function AddPlace({ coords, hasFix, pop, push, showToast, user, onSubmitted, requestFix }){
  const { user: authUser } = useAuth();
  const u = user || authUser;
  const initial = coords && Number.isFinite(coords.lng) && Number.isFinite(coords.lat)
    ? coords
    : FALLBACK_CENTER;
  const [step, setStep] = useState('pin');
  const [mode, setMode] = useState('map');
  const [mapCenter, setMapCenter] = useState({ lng: initial.lng, lat: initial.lat });
  const [viewport, setViewport] = useState({ center: [initial.lng, initial.lat], zoom: PREVIEW_ZOOM });
  const [lockedPoint, setLockedPoint] = useState(null);
  const [draft, setDraft] = useState(BLANK_DRAFT);
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const previewRef = useRef(null);
  const fileInputRef = useRef(null);
  const uploadedPhotoRef = useRef({ file: null, path: null });

  // A GPS fix only ever came from the traveller's own device; the Pangasinan
  // fallback centre is a place to look, not a place they are standing.
  const fix = hasFix && coords && Number.isFinite(coords.lng) && Number.isFinite(coords.lat)
    ? { lng: coords.lng, lat: coords.lat }
    : null;
  const point = resolvePoint({ mode, mapCenter, fix });
  const activePoint = step === 'details' ? (lockedPoint || point) : point;
  const hint = continueHint({ mode, mapCenter, fix });
  const complete = detailsComplete(draft);

  // Switching to "use my location" moves the preview onto the fix; without one
  // the map does not move, because there is nothing honest to move it to.
  useEffect(() => {
    if (step !== 'pin' || mode !== 'gps' || !fix) return;
    setMapCenter({ lng: fix.lng, lat: fix.lat });
    setViewport(v => ({ ...v, center: [fix.lng, fix.lat] }));
  }, [step, mode, fix?.lng, fix?.lat]);

  useEffect(() => {
    const onKeyDown = e => {
      if (e.key === 'Escape' && !busy) pop?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, pop]);

  useEffect(() => () => { if (previewRef.current) URL.revokeObjectURL(previewRef.current); }, []);

  function onViewportChange(v){
    setViewport(v);
    setMapCenter({ lng: v.center[0], lat: v.center[1] });
    if (mode === 'gps' && (!fix || Math.abs(v.center[0] - fix.lng) > 1e-6 || Math.abs(v.center[1] - fix.lat) > 1e-6)) {
      setMode('map');
    }
  }

  function continueToDetails(){
    if (!point) return;
    setLockedPoint({ lng: point.lng, lat: point.lat });
    setStep('details');
  }

  function pickPhoto(e){
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!ALLOWED_PHOTO_TYPES.has(file.type)) {
      showToast('Photo must be a JPEG, PNG, or WebP image', 'error');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      showToast('Photo must be under 5 MB', 'error');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
    previewRef.current = url;
    uploadedPhotoRef.current = { file: null, path: null };
    setPhotoFile(file);
    setPhotoPreview(url);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function clearPhoto(){
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
    uploadedPhotoRef.current = { file: null, path: null };
    setPhotoFile(null);
    setPhotoPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function send(){
    if (!u) { setError('Sign in to send a place.'); return; }
    const submitPoint = lockedPoint || point;
    if (!complete || !submitPoint || busy) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError("You're offline. Try again when you have a signal.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // The photo goes up first, under the traveller's own key, so the row can be
      // written with its path in one go. A failed upload is not worth the form.
      let photoPath = null;
      if (photoFile){
        if (uploadedPhotoRef.current.file === photoFile && uploadedPhotoRef.current.path) {
          photoPath = uploadedPhotoRef.current.path;
        } else {
          const up = await uploadSubmissionPhoto(u, photoKey(), photoFile);
          if (up.error) showToast('Photo could not be uploaded. Sending without it.', 'error', up.error);
          else {
            photoPath = up.path;
            uploadedPhotoRef.current = { file: photoFile, path: up.path };
          }
        }
      }
      const res = await submitPlace(u, { ...draft, ...submitPoint, photoPath });
      if (res.error){ setError(res.error); return; }
      onSubmitted?.();
      setStep('done');
    } catch (err) {
      setError(err?.message || 'Could not send your place. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div
        className="add-place-backdrop"
        aria-hidden="true"
        onClick={() => { if (!busy) pop?.(); }}
      />
      <aside className="spot-sheet add-place-sheet" data-testid="add-place" role="dialog" aria-modal="true" aria-label="Add a missing place">
        <div className="add-place-handle" aria-hidden="true"><span/></div>
        <div className="add-place-head">
          <div style={{ flex:1, minWidth:0 }}>
            <h2 style={{ margin:0, fontSize:19, lineHeight:1.2, letterSpacing:'-.02em' }}>Add a missing place</h2>
            {step !== 'done' && (
              <p style={{ margin:'4px 0 0', fontSize:12.5, lineHeight:1.4, color:'var(--muted-ink)' }}>
                {step === 'pin' ? 'Pin where it is, then tell us what it is.' : 'An editor checks it before it goes live.'}
              </p>
            )}
          </div>
          {step !== 'done' && (
            <button type="button" className="icon-btn" data-testid="add-place-close" aria-label="Close" disabled={busy} onClick={pop}><X size={17}/></button>
          )}
        </div>

        <div className="add-place-body">
          {step === 'pin' && (
            <>
              <div className="seg add-place-seg">
                <button
                  type="button"
                  data-testid="pin-mode-gps"
                  className={mode === 'gps' ? 'on' : ''}
                  onClick={() => { setMode('gps'); if (!fix) requestFix?.(); }}
                >
                  {fix ? 'Use my location now' : 'Waiting for GPS...'}
                </button>
                <button
                  type="button"
                  data-testid="pin-mode-map"
                  className={mode === 'map' ? 'on' : ''}
                  onClick={() => setMode('map')}
                >
                  Choose on map
                </button>
              </div>

              <div className="add-place-map-wrap">
                <Map
                  viewport={viewport}
                  onViewportChange={onViewportChange}
                  center={viewport.center}
                  zoom={PREVIEW_ZOOM}
                  theme="light"
                  className="absolute inset-0"
                />
                <span className="pin-target" aria-hidden="true">
                  <span className="pin-target-head"/>
                  <span className="pin-target-foot"/>
                </span>
              </div>

              <div className="add-place-coords">
                <MapPin size={14} color="var(--primary)" style={{ flexShrink:0 }}/>
                <p data-testid="pin-value" style={{ margin:0, fontSize:12.5, fontWeight:600, letterSpacing:'.01em', fontVariantNumeric:'tabular-nums', color:'var(--ink)' }}>{pointLabel(point)}</p>
              </div>
              <p style={{ margin:'6px 0 0', fontSize:12, color:'var(--muted-ink)' }}>Move the map to place the pin. Pangasinan only for now.</p>
              {hint && <p data-testid="pin-hint" style={{ margin:'6px 0 0', fontSize:12.5, fontWeight:500, color:'var(--accent)' }}>{hint}</p>}
            </>
          )}

          {step === 'details' && (
            <>
              <div className="add-place-coords">
                <MapPin size={14} color="var(--accent)" style={{ flexShrink:0 }}/>
                <span style={{ fontSize:12.5, fontWeight:600, color:'var(--ink)', fontVariantNumeric:'tabular-nums' }}>{pointLabel(activePoint)}</span>
              </div>

              <label style={LABEL} htmlFor="place-name-input">Place name<span style={REQ} aria-hidden="true">*</span></label>
              <TextField id="place-name-input" testid="place-name" autoFocus required maxLength={120} value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} placeholder="e.g. Kapwa Garden Cafe"/>

              <span style={LABEL}>Category<span style={REQ} aria-hidden="true">*</span></span>
              <div style={{ display:'flex', flexWrap:'wrap', gap:8 }}>
                {CATEGORIES.map(c => (
                  <button
                    key={c}
                    type="button"
                    data-testid={'category-' + c}
                    className={'chip' + (draft.category === c ? ' active' : '')}
                    aria-pressed={draft.category === c}
                    onClick={() => setDraft(d => ({ ...d, category: c }))}
                  >{c}</button>
                ))}
              </div>

              <label style={LABEL} htmlFor="place-town-input">Town<span style={REQ} aria-hidden="true">*</span></label>
              <select id="place-town-input" data-testid="place-town" required style={SELECT} value={draft.town} onChange={e => setDraft(d => ({ ...d, town: e.target.value }))}>
                <option value="">Choose a town</option>
                {TOWNS.map(t => <option key={t} value={t}>{t}</option>)}
              </select>

              <label style={LABEL} htmlFor="place-barangay-input">Barangay <span style={{ fontWeight:400, color:'var(--muted-ink)' }}>(optional)</span></label>
              <TextField id="place-barangay-input" testid="place-barangay" maxLength={120} value={draft.barangay} onChange={e => setDraft(d => ({ ...d, barangay: e.target.value }))} placeholder="e.g. Nancayasan"/>

              <label style={LABEL} htmlFor="place-hours-input">Hours <span style={{ fontWeight:400, color:'var(--muted-ink)' }}>(optional, as you know them)</span></label>
              <TextField id="place-hours-input" testid="place-hours" maxLength={120} value={draft.hours} onChange={e => setDraft(d => ({ ...d, hours: e.target.value }))} placeholder="e.g. 10am-9pm daily"/>

              <label style={LABEL} htmlFor="place-price-input">Price range <span style={{ fontWeight:400, color:'var(--muted-ink)' }}>(optional)</span></label>
              <TextField id="place-price-input" testid="place-price" maxLength={120} value={draft.price} onChange={e => setDraft(d => ({ ...d, price: e.target.value }))} placeholder="e.g. ₱150-₱400 per person"/>

              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', margin:'14px 0 6px' }}>
                <label style={{ fontSize:12, fontWeight:600, color:'var(--ink)' }} htmlFor="place-note-input">Why should this be on the map?</label>
                <span data-testid="note-count" style={{ fontSize:11, color:'var(--muted-ink)', fontVariantNumeric:'tabular-nums' }}>
                  {draft.note.length}/{NOTE_MAX}
                </span>
              </div>
              <textarea id="place-note-input" data-testid="place-note" rows={3} maxLength={NOTE_MAX} value={draft.note} onChange={e => setDraft(d => ({ ...d, note: e.target.value }))} style={{ ...SELECT, resize:'none', lineHeight:1.5 }} placeholder="A line for the editor reviewing it."/>

              <span style={LABEL}>Photo <span style={{ fontWeight:400, color:'var(--muted-ink)' }}>(optional)</span></span>
              <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                <label htmlFor="place-photo-input" className={'photo-tile' + (photoPreview ? ' has-photo' : '')}>
                  {photoPreview
                    ? <img src={photoPreview} alt="Selected place"/>
                    : <><ImagePlus size={18}/><span>Add a photo</span></>}
                </label>
                {photoPreview && (
                  <button type="button" data-testid="remove-photo" onClick={clearPhoto} style={{ background:'none', border:'none', color:'var(--muted-ink)', fontSize:12.5, fontWeight:600, cursor:'pointer' }}>Remove</button>
                )}
              </div>
              <input ref={fileInputRef} id="place-photo-input" data-testid="place-photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={pickPhoto} style={{ display:'none' }}/>
              <p style={{ margin:'6px 0 0', fontSize:11.5, color:'var(--muted-ink)' }}>Reviewed before it appears.</p>

              {error && <p data-testid="add-place-error" role="alert" style={{ margin:'12px 0 0', fontSize:12.5, fontWeight:600, color:'var(--accent)' }}>{error}</p>}
            </>
          )}

          {step === 'done' && (
            <div style={{ textAlign:'center', padding:'20px 0 8px' }}>
              <span className="done-badge"><Check size={26}/></span>
              <h3 style={{ margin:'14px 0 0', fontSize:19 }}>Sent for review</h3>
              <p style={{ margin:'8px 0 0', fontSize:13, lineHeight:1.55, color:'var(--muted-ink)' }}>
                It appears on the map once an editor approves it. You can follow it in Profile → My submissions.
              </p>
              <div style={{ marginTop:20, display:'grid', gap:10 }}>
                <PrimaryBtn testid="add-place-done" onClick={pop}>Done</PrimaryBtn>
                <button
                  type="button"
                  data-testid="view-my-submissions"
                  onClick={() => { push?.({ name: 'mySubmissions' }); pop?.(); }}
                  style={{ background:'none', border:'none', padding:'8px 0', color:'var(--primary)', fontSize:13, fontWeight:600, cursor:'pointer' }}
                >
                  View my submissions
                </button>
              </div>
            </div>
          )}
        </div>

        {step === 'pin' && (
          <div className="add-place-foot">
            <PrimaryBtn testid="pin-continue" disabled={!point} onClick={continueToDetails}>Continue</PrimaryBtn>
          </div>
        )}

        {step === 'details' && (
          <div className="add-place-foot">
            <PrimaryBtn testid="send-submission" disabled={!complete || busy} onClick={send}>{busy ? 'Sending...' : 'Send for review'}</PrimaryBtn>
            <button
              type="button"
              data-testid="back-to-pin"
              disabled={busy}
              onClick={() => { setLockedPoint(null); setStep('pin'); }}
              style={{ width:'100%', background:'none', border:'none', padding:'8px 0 2px', color:'var(--muted-ink)', fontSize:13, fontWeight:600, cursor:'pointer' }}
            >
              Back
            </button>
          </div>
        )}
      </aside>
    </>
  );
}

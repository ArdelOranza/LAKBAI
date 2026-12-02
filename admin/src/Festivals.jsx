import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { PhotoFields, validatePhotoUrls } from './PhotoFields.jsx';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const BLANK = {
  name: '', town: '', district: '', month: '', day: '', endMonth: '', endDay: '',
  vague: false, dateLabel: '', blurb: '', whatToDo: '', photos: [], source: '', lng: '', lat: '',
};

function toForm(f){
  if (!f) return { ...BLANK, photos: [] };
  return {
    name: f.name || '',
    town: f.town || '',
    district: String(f.district || ''),
    month: f.month == null ? '' : String(f.month),
    day: f.day == null ? '' : String(f.day),
    endMonth: f.endMonth == null ? '' : String(f.endMonth),
    endDay: f.endDay == null ? '' : String(f.endDay),
    vague: Boolean(f.vague),
    dateLabel: f.dateLabel || '',
    blurb: f.blurb || '',
    whatToDo: (f.whatToDo || []).join('\n'),
    photos: (f.photos || []).slice(),
    source: f.source || '',
    lng: f.lng == null ? '' : String(f.lng),
    lat: f.lat == null ? '' : String(f.lat),
  };
}

const monthName = m => MONTHS[Number(m) - 1] || '';

export default function Festivals(){
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [isNew, setIsNew] = useState(false);
  const [form, setForm] = useState({ ...BLANK, photos: [] });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');

  const selected = rows.find(r => r.id === selectedId) || null;
  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = term
      ? rows.filter(f => [f.name, f.town, f.district, monthName(f.month), ...(f.whatToDo || [])].join(' ').toLowerCase().includes(term))
      : rows;
    return list.slice().sort((a, b) => (a.month - b.month) || (a.day - b.day) || String(a.name).localeCompare(String(b.name)));
  }, [rows, q]);

  async function load(){
    setErr('');
    setLoading(true);
    try {
      const { festivals } = await api.festivals();
      setRows(festivals || []);
    } catch (e) {
      setErr(e.message || 'Could not load festivals.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function set(k, v){ setForm(f => ({ ...f, [k]: v })); }

  function edit(f){
    setSelectedId(f.id);
    setIsNew(false);
    setForm(toForm(f));
    setErr('');
    setNotice('');
  }

  function createNew(){
    setSelectedId(null);
    setIsNew(true);
    setForm({ ...BLANK, photos: [] });
    setErr('');
    setNotice('');
  }

  function buildPayload(){
    const month = Number(form.month);
    const day = Number(form.day);
    if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error('Month must be 1..12.');
    if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('Day must be 1..31.');
    const endMonth = form.endMonth === '' ? month : Number(form.endMonth);
    const endDay = form.endDay === '' ? day : Number(form.endDay);
    if (!Number.isInteger(endMonth) || endMonth < 1 || endMonth > 12) throw new Error('End month must be 1..12.');
    if (!Number.isInteger(endDay) || endDay < 1 || endDay > 31) throw new Error('End day must be 1..31.');
    const lngStr = String(form.lng ?? '').trim();
    const latStr = String(form.lat ?? '').trim();
    if ((lngStr === '') !== (latStr === '')) throw new Error('Longitude and latitude must be set together.');
    const lng = lngStr === '' ? undefined : Number(lngStr);
    const lat = latStr === '' ? undefined : Number(latStr);
    if (lngStr !== '' && (!Number.isFinite(lng) || !Number.isFinite(lat))) {
      throw new Error('Longitude and latitude must be valid numbers.');
    }
    return {
      name: form.name.trim(),
      town: form.town.trim(),
      district: form.district,
      month,
      day,
      endMonth,
      endDay,
      vague: Boolean(form.vague),
      dateLabel: form.dateLabel.trim(),
      blurb: form.blurb.trim(),
      whatToDo: form.whatToDo.split('\n').map(s => s.trim()).filter(Boolean),
      photos: validatePhotoUrls(form.photos),
      source: form.source.trim(),
      ...(lngStr !== '' ? { lng, lat } : {}),
    };
  }

  async function save(){
    if (busy) return;
    setErr('');
    setNotice('');
    let payload;
    try {
      payload = buildPayload();
    } catch (e) {
      setErr(e.message);
      return;
    }
    setBusy(true);
    try {
      if (isNew){
        const { festival } = await api.createFestival(payload);
        setRows(list => [...list, festival]);
        setSelectedId(festival.id);
        setIsNew(false);
        setForm(toForm(festival));
        setNotice(`Saved "${festival.name}".`);
      } else {
        const { festival } = await api.updateFestival(selectedId, payload);
        setRows(list => list.map(f => (f.id === festival.id ? festival : f)));
        setForm(toForm(festival));
        setNotice(`Saved "${festival.name}".`);
      }
    } catch (e) {
      setErr(e.message || 'Could not save the festival.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(){
    if (!selected || busy) return;
    if (!confirm(`Delete "${selected.name}"? A curated festival is hidden; an added one is removed.`)) return;
    setErr('');
    setNotice('');
    setBusy(true);
    try {
      await api.removeFestival(selectedId);
      setRows(list => list.filter(f => f.id !== selectedId));
      setNotice(`Deleted "${selected.name}".`);
      setSelectedId(null);
      setIsNew(false);
      setForm({ ...BLANK, photos: [] });
    } catch (e) {
      setErr(e.message || 'Could not delete the festival.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workspace" data-testid="festivals">
      <div className="list">
        <div className="field" style={{ display: 'flex', gap: 8, padding: 10, borderBottom: '1px solid #f0f0f0' }}>
          <input
            className="input"
            placeholder="Search festivals"
            aria-label="Search festivals"
            data-testid="festival-search"
            value={q}
            onChange={e => setQ(e.target.value)}
          />
          <button type="button" className="btn" onClick={createNew} data-testid="festival-create">New</button>
        </div>
        {filtered.map(f => (
          <button
            key={f.id}
            type="button"
            data-testid="festival-row"
            onClick={() => edit(f)}
            className={`row ${selectedId === f.id ? 'on' : ''}`}
            style={{ textAlign: 'left', cursor: 'pointer' }}
          >
            <span className="row-title">{f.name}</span>
            <span className="row-meta">
              {[f.town, f.district, monthName(f.month), f.vague ? '' : f.day].filter(Boolean).join(' · ')}
            </span>
            <span className={`row-badge ${(f.photos || []).length ? 'ok' : 'miss'}`}>
              {(f.photos || []).length ? `${f.photos.length} photo${f.photos.length === 1 ? '' : 's'}` : 'No photo yet'}
            </span>
          </button>
        ))}
        {!filtered.length && (
          <div className="empty">{loading ? 'Loading festivals...' : q.trim() ? 'No festivals match.' : 'No festivals yet.'}</div>
        )}
      </div>

      <div className="editor" data-testid="festival-editor">
        {!isNew && !selected ? (
          <div className="empty">{loading ? 'Loading festivals...' : 'Select a festival on the left, or create a new one.'}</div>
        ) : (
          <>
            <h2>{isNew ? 'New festival' : selected.name}</h2>
            <div className="hint">
              {isNew ? 'Added festivals appear in the app as soon as the traveller loads events.' : `${selected.id} · edits go live to the traveller app immediately.`}
            </div>

            {err && <p role="alert" data-testid="festival-error" className="error">{err}</p>}
            {notice && <p role="status" data-testid="festival-notice" className="notice">{notice}</p>}

            <label className="input-label" htmlFor="ff-name">Name</label>
            <input id="ff-name" className="input" value={form.name} onChange={e => set('name', e.target.value)} data-testid="ff-name" />

            <label className="input-label" htmlFor="ff-town">Town</label>
            <input id="ff-town" className="input" value={form.town} onChange={e => set('town', e.target.value)} data-testid="ff-town" />

            <div className="two">
              <div>
                <label className="input-label" htmlFor="ff-district">District</label>
                <select id="ff-district" className="input" value={form.district} onChange={e => set('district', e.target.value)} data-testid="ff-district">
                  <option value="">—</option>
                  {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={'District ' + n}>{'District ' + n}</option>)}
                </select>
              </div>
              <div>
                <label className="input-label" htmlFor="ff-source">Source URL</label>
                <input id="ff-source" className="input" value={form.source} onChange={e => set('source', e.target.value)} data-testid="ff-source" placeholder="https://..." />
              </div>
            </div>

            <div className="two">
              <div>
                <label className="input-label" htmlFor="ff-month">Start month / day</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input id="ff-month" className="input" type="number" min="1" max="12" value={form.month} onChange={e => set('month', e.target.value)} data-testid="ff-month" placeholder="Month" />
                  <input className="input" type="number" min="1" max="31" value={form.day} onChange={e => set('day', e.target.value)} data-testid="ff-day" placeholder="Day" aria-label="Start day" />
                </div>
              </div>
              <div>
                <label className="input-label" htmlFor="ff-end-month">End month / day</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input id="ff-end-month" className="input" type="number" min="1" max="12" value={form.endMonth} onChange={e => set('endMonth', e.target.value)} data-testid="ff-end-month" placeholder="Month" />
                  <input className="input" type="number" min="1" max="31" value={form.endDay} onChange={e => set('endDay', e.target.value)} data-testid="ff-end-day" placeholder="Day" aria-label="End day" />
                </div>
              </div>
            </div>

            <label className="input-label" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
              <input type="checkbox" checked={form.vague} onChange={e => set('vague', e.target.checked)} data-testid="ff-vague" />
              Date is approximate (show the month only)
            </label>

            <label className="input-label" htmlFor="ff-date-label">Date label</label>
            <input id="ff-date-label" className="input" value={form.dateLabel} onChange={e => set('dateLabel', e.target.value)} data-testid="ff-date-label" placeholder="March 21–22" />

            <label className="input-label" htmlFor="ff-blurb">Blurb</label>
            <textarea id="ff-blurb" className="input" rows={3} value={form.blurb} onChange={e => set('blurb', e.target.value)} data-testid="ff-blurb" />

            <label className="input-label" htmlFor="ff-what">What to do (one per line)</label>
            <textarea id="ff-what" className="input" rows={3} value={form.whatToDo} onChange={e => set('whatToDo', e.target.value)} data-testid="ff-what" />

            <div className="two">
              <div>
                <label className="input-label" htmlFor="ff-lng">Longitude</label>
                <input id="ff-lng" className="input" value={form.lng} onChange={e => set('lng', e.target.value)} data-testid="ff-lng" placeholder="120.23" />
              </div>
              <div>
                <label className="input-label" htmlFor="ff-lat">Latitude</label>
                <input id="ff-lat" className="input" value={form.lat} onChange={e => set('lat', e.target.value)} data-testid="ff-lat" placeholder="16.03" />
              </div>
            </div>

            <label className="input-label">Photos</label>
            <PhotoFields photos={form.photos} onChange={v => set('photos', v)} />

            <div style={{ display: 'flex', gap: 8, marginTop: 18, flexWrap: 'wrap' }}>
              <button type="button" className="btn" onClick={save} disabled={busy} data-testid="festival-save">{busy ? 'Saving' : 'Save festival'}</button>
              {!isNew && <button type="button" className="btn danger" onClick={remove} disabled={busy} data-testid="festival-delete">Delete</button>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
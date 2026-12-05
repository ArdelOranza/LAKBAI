// Admin review queue for photos travellers add to places that have none.
//
// A submission is private until it is approved here: the previews are signed
// URLs, and approving copies them into the public bucket and attaches them to
// the place (server/placePhotoQueue.js). Rejecting needs a short reason the
// traveller can act on.
import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const NOTE_MIN = 5;
const NOTE_MAX = 200;
const STATUS_LABEL = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };
const STATUSES = ['pending', 'approved', 'rejected'];

function fmtDate(value) {
  if (!value) return '';
  try {
    return new Date(value).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  } catch { return String(value); }
}

export default function PhotoReviews({ onCount }) {
  const [status, setStatus] = useState('pending');
  const [rows, setRows] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [images, setImages] = useState([]);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState('');
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const listReqRef = useRef(0);
  const imageReqRef = useRef(0);

  const selected = rows.find(r => r.id === selectedId) || null;

  useEffect(() => {
    load('pending');
    return () => { listReqRef.current += 1; imageReqRef.current += 1; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function load(nextStatus = status) {
    const reqId = ++listReqRef.current;
    setBusy(true);
    setErr('');
    try {
      const { submissions } = await api.listPhotoReviews(nextStatus);
      if (listReqRef.current !== reqId) return;
      const list = submissions || [];
      setRows(list);
      setLoaded(true);
      if (nextStatus === 'pending') onCount?.(list.length);
    } catch (e) {
      if (listReqRef.current === reqId) setErr(e.message || 'Could not load photo reviews');
    } finally {
      if (listReqRef.current === reqId) setBusy(false);
    }
  }

  function changeStatus(next) {
    imageReqRef.current += 1;
    setStatus(next);
    setSelectedId(null);
    setImages([]);
    setNote('');
    setNoteError('');
    setNotice('');
    load(next);
  }

  function select(row) {
    setSelectedId(row.id);
    setImages([]);
    setNote('');
    setNoteError('');
    setErr('');
    setNotice('');
    const reqId = ++imageReqRef.current;
    Promise.all((row.paths || []).map((_, i) => api.photoReviewPhoto(row.id, i)
      .then(r => r.url)
      .catch(() => null)))
      .then(urls => {
        if (imageReqRef.current === reqId) setImages(urls.filter(Boolean));
      });
  }

  function clearSelection() {
    imageReqRef.current += 1;
    setSelectedId(null);
    setImages([]);
    setNote('');
    setNoteError('');
  }

  async function approve() {
    if (!selected || busy) return;
    setBusy(true);
    setErr('');
    setNotice('');
    try {
      await api.approvePhotoReview(selected.id);
      setNotice(`Approved photos for "${selected.place_name}". They are live on the place now.`);
      clearSelection();
      await load(status);
    } catch (e) {
      setErr(e.message || 'Could not approve these photos');
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    if (!selected || busy) return;
    const reason = note.trim();
    if (reason.length < NOTE_MIN || reason.length > NOTE_MAX) {
      setNoteError(`Write ${NOTE_MIN}-${NOTE_MAX} characters so the traveller knows why.`);
      return;
    }
    setNoteError('');
    setErr('');
    setNotice('');
    setBusy(true);
    try {
      await api.rejectPhotoReview(selected.id, reason);
      setNotice(`Rejected photos for "${selected.place_name}". The traveller will see your reason.`);
      clearSelection();
      await load(status);
    } catch (e) {
      setErr(e.message || 'Could not reject these photos');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="admin-bar">
        <div className="seg" role="tablist" aria-label="Photo review status">
          {STATUSES.map(st => (
            <button
              key={st}
              className={status === st ? 'on' : ''}
              data-testid={'photo-status-' + st}
              onClick={() => changeStatus(st)}
            >
              {STATUS_LABEL[st]}
            </button>
          ))}
        </div>
        <button className="btn secondary" onClick={() => load()} disabled={busy} data-testid="photo-review-refresh">Refresh</button>
      </div>

      {err && <p className="error" role="alert" data-testid="photo-review-error">{err}</p>}
      {notice && <p className="notice" role="status" data-testid="photo-review-notice">{notice}</p>}

      <div className="workspace">
        <div className="list" data-testid="photo-review-list">
          {rows.map(row => (
            <button
              key={row.id}
              data-testid="photo-review-row"
              onClick={() => select(row)}
              className={`row ${selectedId === row.id ? 'on' : ''}`}
              style={{ textAlign: 'left', cursor: 'pointer' }}
            >
              <span className="row-title">{row.place_name}</span>
              <span className="row-meta">
                {[
                  row.town,
                  `${(row.paths || []).length} photo${(row.paths || []).length === 1 ? '' : 's'}`,
                  fmtDate(row.created_at),
                ].filter(Boolean).join(' · ')}
              </span>
              <span className={`row-badge ${row.status === 'pending' ? 'miss' : 'ok'}`}>
                {STATUS_LABEL[row.status] || row.status}
              </span>
            </button>
          ))}
          {!rows.length && (
            <div className="empty">
              {busy ? 'Loading photo reviews...'
                : loaded ? (status === 'pending'
                  ? 'No traveller photos waiting for review.'
                  : `No ${status} photo reviews yet.`)
                : 'Open the queue to start reviewing.'}
            </div>
          )}
        </div>

        <div className="editor" data-testid="photo-review-editor">
          {!selected ? (
            <div className="empty">
              {loaded ? 'Select a photo submission on the left to review it.' : 'Loading photo reviews...'}
            </div>
          ) : (
            <>
              <h2>{selected.place_name}</h2>
              <div className="hint">
                {[
                  selected.town,
                  'place: ' + selected.place_id,
                  selected.created_at ? 'submitted ' + fmtDate(selected.created_at) : '',
                ].filter(Boolean).join(' · ')}
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                {images.map((url, i) => (
                  <img
                    key={url + i}
                    data-testid="photo-review-photo"
                    className="photo-thumb"
                    src={url}
                    alt={`Submitted photo ${i + 1}`}
                    referrerPolicy="no-referrer"
                    style={{ width: 140, height: 110 }}
                  />
                ))}
                {!images.length && <div className="hint">Loading private previews...</div>}
              </div>

              {selected.status === 'pending' ? (
                <>
                  <label className="input-label" htmlFor="photo-review-note">Reason (only needed to reject)</label>
                  <textarea
                    id="photo-review-note"
                    className="input"
                    rows={3}
                    data-testid="photo-review-note"
                    value={note}
                    onChange={e => setNote(e.target.value)}
                    placeholder="What should the traveller know?"
                  />
                  <div className="hint">{note.trim().length}/{NOTE_MAX} characters; a rejection needs {NOTE_MIN}-{NOTE_MAX}.</div>
                  {noteError && <p className="error" role="alert" data-testid="photo-review-note-error">{noteError}</p>}

                  <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                    <button className="btn" data-testid="photo-review-approve" onClick={approve} disabled={busy}>
                      {busy ? 'Working' : 'Approve and publish'}
                    </button>
                    <button className="btn secondary" data-testid="photo-review-reject" onClick={reject} disabled={busy}>Reject</button>
                  </div>
                </>
              ) : (
                <div className="hint" style={{ marginTop: 14 }}>
                  {STATUS_LABEL[selected.status] || selected.status}
                  {selected.reviewed_at ? ' on ' + fmtDate(selected.reviewed_at) : ''}
                  {selected.review_note ? ': ' + selected.review_note : ''}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

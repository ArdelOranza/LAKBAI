import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, Share2, Heart, Camera, MapPin, Star, Navigation, CirclePlus, CircleCheck,
  Clock, Waves, UtensilsCrossed, Music, Mountain, Landmark, User, ImagePlus, X, ShieldCheck, ChevronLeft, ChevronRight,
} from 'lucide-react';
import {
  saveFavorite, removeFavorite, listFavorites, listPlaceReviews, postReview,
  uploadPlacePhoto, submitPlacePhotos, listMyPlacePhotos,
} from '../store.js';
import { fetchCatalogue } from '../catalogue.js';
import { placeImage, mapboxToken } from '../staticMap.js';
import { useAuth } from '../AuthContext.jsx';
import { dateRange, bannerDate } from '../festival.js';
import { feeLabel } from '../filters.js';
import { haversineKm, formatDistance } from '../geo.js';
import { PhotoPlaceholder } from '../ui.jsx';
import { safeExternalUrl } from '../extLinks.js';
import { shareUrl } from '../siteLinks.js';
import { shareLink } from '../share.js';
import { attachCarouselDrag } from '../carousel.js';
import { canAddPhotos, photoError as validatePhotoFile, MAX_PHOTOS, pendingText } from '../placePhotos.js';

const CAT_ICON = [
  [/beach|coast|island|sea|shore/i, Waves],
  [/food|dining|restaurant|cafe|grill|market/i, UtensilsCrossed],
  [/festival|event|fiesta|cultur|music/i, Music],
  [/nature|waterfall|mountain|hike|camp|forest|river/i, Mountain],
  [/histor|heritage|church|museum/i, Landmark],
];
const iconFor = text => (CAT_ICON.find(([re]) => re.test(text)) || [null, MapPin])[1];
const isFree = fees => fees === 0 || /free|none|no fee|₱?0\b/i.test(String(fees ?? ''));
const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const MAX_VISITOR_REVIEWS = 6;
const MAX_REVIEWS = 8;
/** "2024-07-22" as a readable date; an unparseable value is shown as written. */
function reviewDate(value){
  const d = new Date(String(value) + 'T00:00:00');
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' });
}
function editionText(a, b){
  const left = MONTHS[a.getMonth()] + ' ' + a.getDate();
  if (!b || b.getTime() === a.getTime()) return left;
  return left + ' - ' + MONTHS[b.getMonth()] + ' ' + b.getDate();
}

const normKey = v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function findCatalogueMatch(place, list){
  if (!place || !Array.isArray(list) || !list.length) return null;
  if (place.id != null && place.id !== '') {
    const byId = list.find(c => c && c.id === place.id);
    if (byId) return byId;
  }
  const name = normKey(place.name);
  if (!name) return null;
  const town = normKey(place.town);
  if (town) {
    const byNameTown = list.find(c => c && normKey(c.name) === name && normKey(c.town) === town);
    if (byNameTown) return byNameTown;
  }
  return list.find(c => c && normKey(c.name) === name && (!town || !normKey(c.town))) || null;
}

export default function PlaceDetail({ place, coords, hasFix = true, user, pop, showToast, openDirections }){
  const { user: authUser } = useAuth();
  const u = user || authUser;
  const [freshPhotoData, setFreshPhotoData] = useState(null);
  const [brokenImgs, setBrokenImgs] = useState({});
  const [slide, setSlide] = useState(0);
  const heroTrackRef = useRef(null);
  const reviewBoxRef = useRef(null);
  const p = freshPhotoData ? { ...(place || {}), ...freshPhotoData } : (place || {});
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reviews, setReviews] = useState([]);
  const [showAllVisitorReviews, setShowAllVisitorReviews] = useState(false);
  const [showAllReviews, setShowAllReviews] = useState(false);
  const [reviewScore, setReviewScore] = useState(5);
  const [reviewText, setReviewText] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  // Photos a traveller adds to a place that has none. The files upload to the
  // private bucket first; only an admin approval makes them public.
  const [photoSheetOpen, setPhotoSheetOpen] = useState(false);
  const [pickedPhotos, setPickedPhotos] = useState([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [pendingPhotos, setPendingPhotos] = useState(null);
  const photoInputRef = useRef(null);
  const previewUrlsRef = useRef([]);
  const km = hasFix && Number.isFinite(coords?.lng) && Number.isFinite(coords?.lat)
    ? haversineKm(coords.lng, coords.lat, p.lng, p.lat)
    : null;
  const rawPhotos = (p.photos && p.photos.length) ? p.photos : (p.photo ? [p.photo] : []);
  const photos = rawPhotos.length ? [...new Set(rawPhotos.filter(Boolean))] : null;
  const uniqueCategories = [...new Map((p.categories || []).filter(Boolean).map(c => [String(c).trim().toLowerCase(), c])).values()];
  const uniqueWhatToDo = [...new Map((p.whatToDo || []).filter(Boolean).map(item => [String(item).trim().toLowerCase(), item])).values()];
  const addPhotosAvailable = canAddPhotos(p);
  const photosPending = Boolean(pendingPhotos && pendingPhotos.status === 'pending');
  // Scraped visitor reviews travel with a place from the dataset. They are not
  // ours and not the traveller's, so they render in their own labelled section.
  const visitorReviews = Array.isArray(p.visitorReviews) ? p.visitorReviews : [];
  // U14-A: a place that only has a location still gets a real image: its static map.
  const heroPhoto = placeImage(p, mapboxToken(), { width: 600, height: 340 });
  const gallery = photos && photos.length ? photos : (heroPhoto ? [heroPhoto] : []);
  useEffect(() => { setSlide(0); }, [p.id, p.name]);
  useEffect(() => attachCarouselDrag(heroTrackRef.current), [gallery.length]);
  // The review box grows with what the traveller writes. No corner drag: the
  // height is derived from the content, capped so the form never swallows the
  // page, and scrolls once it hits the cap. Collapse before measuring, or a
  // fixed height makes scrollHeight report the box itself and it never shrinks.
  useEffect(() => {
    const el = reviewBoxRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const content = el.scrollHeight || 0;
    const height = Math.min(220, Math.max(96, content));
    el.style.height = height + 'px';
    el.style.overflowY = content > 220 ? 'auto' : 'hidden';
  }, [reviewText]);
  function goToSlide(idx){
    if (!gallery.length) return;
    const clamped = Math.max(0, Math.min(gallery.length - 1, idx));
    setSlide(clamped);
    const el = heroTrackRef.current;
    if (el && typeof el.scrollTo === 'function') {
      el.scrollTo({ left: clamped * el.clientWidth, behavior: 'smooth' });
    }
  }
  // Wikimedia images are free-licensed but need attribution: link to the file page.
  const photoCredit = p.photoSource === 'wikimedia' && p.photoPage ? safeExternalUrl(p.photoPage) : '';
  const when = bannerDate(p)
    || (p.festival ? dateRange(p.festival) : null)
    || (p.starts instanceof Date ? editionText(p.starts, p.ends) : null);

  // Refresh photo fields from the live/cached catalogue when opening a place
  // from a stale saved item or cached Home card, without blocking initial render.
  useEffect(() => {
    let alive = true;
    setFreshPhotoData(null);
    if (!place || (!place.id && !place.name)) return undefined;
    fetchCatalogue()
      .then(list => {
        if (!alive || !Array.isArray(list) || !list.length) return;
        const match = findCatalogueMatch(place, list);
        if (!match) return;
        const freshPhotos = Array.isArray(match.photos) ? match.photos.filter(u => typeof u === 'string' && u.trim()) : [];
        const freshPhoto = typeof match.photo === 'string' && match.photo.trim() ? match.photo.trim() : (freshPhotos[0] || null);
        if (!freshPhoto && !freshPhotos.length) return;
        setFreshPhotoData({
          photo: freshPhoto,
          photos: freshPhotos.length ? freshPhotos : [freshPhoto],
          photoSource: match.photoSource !== undefined ? match.photoSource : place.photoSource,
          photoPage: match.photoPage !== undefined ? match.photoPage : place.photoPage,
        });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [place?.id, place?.name, place?.town]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    setSaved(false);
    setReviews([]);
    setShowAllVisitorReviews(false);
    setShowAllReviews(false);
    listFavorites(u)
      .then(r => { if (alive) setSaved((r?.data || []).some(f => f.place_id === p.id)); })
      .catch(() => {});
    listPlaceReviews(p.id || p.name, p.name)
      .then(rs => { if (alive) setReviews(rs || []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [p.id, p.name, u?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The pending pill survives a reload: ask for this traveller's latest
  // submission on this place, but never block the detail screen on it.
  useEffect(() => {
    let alive = true;
    setPendingPhotos(null);
    if (!u || !place?.id) return undefined;
    listMyPlacePhotos(u, place.id)
      .then(sub => { if (alive && sub && sub.status === 'pending') setPendingPhotos(sub); })
      .catch(() => {});
    return () => { alive = false; };
  }, [u?.id, place?.id]);

  // Object URLs for the picker previews live as long as the screen does.
  useEffect(() => () => {
    previewUrlsRef.current.forEach(url => { try { URL.revokeObjectURL(url); } catch { /* already gone */ } });
    previewUrlsRef.current = [];
  }, []);

  const reviewCount = typeof p.reviews === 'number' ? p.reviews : reviews.length;
  const guestRating = reviews.length
    ? reviews.reduce((a, r) => a + Number(r.score || 0), 0) / reviews.length
    : null;
  const rating = typeof p.rating === 'number' ? p.rating : guestRating;
  const distribution = [5, 4, 3, 2, 1].map(n => {
    const n_ = reviews.filter(r => Math.round(r.score) === n).length;
    return { n, pct: reviews.length ? Math.round((n_ / reviews.length) * 100) : 0 };
  });
  const topTag = rating != null && rating >= 4.5 && (p.categories || [])[0]
    ? 'Top Rated ' + String(p.categories[0]).replace(/\s*&\s*.*$/, '')
    : null;

  async function toggleSave(){
    if (saving) return;
    if (!u) { showToast('Sign in to save', 'error'); return; }
    setSaving(true);
    try {
      const wasSaved = saved;
      const res = wasSaved ? await removeFavorite(u, p.id) : await saveFavorite(u, p);
      if (res?.error && !res?.queued) {
        showToast(typeof res.error === 'string' ? res.error : (res.error.message || 'Could not update saved places'), 'error');
        return;
      }
      if (res?.queued) {
        setSaved(!wasSaved);
        showToast(
          res.error
            ? (wasSaved ? 'Could not sync removal yet, will retry when online' : 'Could not sync yet, will retry when online')
            : (wasSaved ? 'Removed (will sync when online)' : 'Saved (will sync when online)'),
          res.error ? 'error' : undefined
        );
        return;
      }
      setSaved(!wasSaved);
      showToast(wasSaved ? 'Removed from Trip' : 'Added to Trip');
    } catch (e) {
      showToast(e && e.message ? e.message : 'Could not update saved places', 'error');
    } finally {
      setSaving(false);
    }
  }
  async function submitReview(e){
    e.preventDefault();
    if (submittingReview) return;
    if (!u) { showToast('Sign in to post a review', 'error'); return; }
    const score = Math.min(5, Math.max(1, Number(reviewScore) || 5));
    const text = reviewText.trim();
    setSubmittingReview(true);
    try {
      const res = await postReview(u, p, score, text);
      if (res?.error && !res?.queued) {
        showToast(typeof res.error === 'string' ? res.error : (res.error.message || 'Could not post review'), 'error');
        return;
      }
      const optimistic = {
        id: 'local-' + Date.now(),
        place_id: p.id,
        place_name: p.name,
        score,
        text,
        created_at: new Date().toISOString(),
      };
      setReviews(prev => [optimistic, ...prev]);
      setReviewScore(5);
      setReviewText('');
      if (res?.queued) {
        showToast(
          res.error ? 'Could not sync review yet, will retry when online' : 'Review saved (will sync when online)',
          res.error ? 'error' : undefined
        );
      } else {
        showToast('Review posted');
      }
    } catch (err) {
      showToast(err && err.message ? err.message : 'Could not post review', 'error');
    } finally {
      setSubmittingReview(false);
    }
  }
  async function share(){
    // Inside the APK window.location is https://localhost; share the public
    // site instead, or the recipient gets a dead link.
    const url = shareUrl();
    const where = p.town ? `${p.name}, ${p.town}` : p.name;
    const res = await shareLink({ title: p.name || 'LakbAI', text: where ? `Check out ${where} on LakbAI` : '', url });
    if (res.cancelled) return;
    if (res.ok && res.method === 'copy') showToast('Link copied');
    else if (!res.ok) showToast(res.error || 'Could not share link', 'error');
  }

  function openPhotoSheet(){
    if (!u) { showToast('Sign in to add photos', 'error'); return; }
    setPhotoError('');
    setPhotoSheetOpen(true);
  }

  function closePhotoSheet(){
    if (photoBusy) return;
    setPhotoError('');
    setPhotoSheetOpen(false);
  }

  function pickPhotos(e){
    const files = Array.from((e.target && e.target.files) || []);
    if (!files.length) return;
    const room = MAX_PHOTOS - pickedPhotos.length;
    if (room <= 0) {
      setPhotoError(`You can add up to ${MAX_PHOTOS} photos.`);
      e.target.value = '';
      return;
    }
    const next = [];
    let problem = '';
    for (const file of files.slice(0, room)){
      const err = validatePhotoFile(file);
      if (err) { problem = err; continue; }
      const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : null;
      if (url) previewUrlsRef.current.push(url);
      next.push({ file, url });
    }
    if (files.length > room) problem = `You can add up to ${MAX_PHOTOS} photos.`;
    setPhotoError(problem);
    if (next.length) setPickedPhotos(prev => [...prev, ...next]);
    e.target.value = '';
  }

  function removePicked(index){
    setPickedPhotos(prev => {
      const item = prev[index];
      if (item && item.url){
        try { URL.revokeObjectURL(item.url); } catch { /* already gone */ }
        previewUrlsRef.current = previewUrlsRef.current.filter(url => url !== item.url);
      }
      return prev.filter((_, i) => i !== index);
    });
    setPhotoError('');
  }

  async function sendPhotos(){
    if (photoBusy) return;
    if (!u) { showToast('Sign in to add photos', 'error'); return; }
    if (!pickedPhotos.length) { setPhotoError('Choose at least one photo first.'); return; }
    setPhotoBusy(true);
    setPhotoError('');
    try {
      const paths = [];
      for (const item of pickedPhotos){
        const key = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
        const up = await uploadPlacePhoto(u, key, item.file);
        if (up?.error){
          setPhotoError(typeof up.error === 'string' ? up.error : 'Photo could not be uploaded. Try again.');
          return;
        }
        paths.push(up.path);
      }
      const res = await submitPlacePhotos(u, p, paths);
      if (res?.error){ setPhotoError(res.error); return; }
      previewUrlsRef.current.forEach(url => { try { URL.revokeObjectURL(url); } catch { /* already gone */ } });
      previewUrlsRef.current = [];
      setPickedPhotos([]);
      setPendingPhotos({ id: res.data?.id, status: 'pending', paths });
      setPhotoSheetOpen(false);
      showToast(`Thanks! Your ${paths.length} ${paths.length === 1 ? 'photo' : 'photos'} are pending review.`);
    } catch (err) {
      setPhotoError(err && err.message ? err.message : 'Could not send your photos. Try again.');
    } finally {
      setPhotoBusy(false);
    }
  }

  return (
    <div style={{ flex:1, overflowY:'auto', background:'#fff' }}>
      <div className="detail-hero" style={{ position:'relative', height:260, background:'#EDF1F7', overflow:'hidden' }}>
        {gallery.length > 0 ? (
          <div
            ref={heroTrackRef}
            className="detail-carousel"
            onScroll={e => {
              const w = Math.max(1, e.currentTarget.clientWidth);
              const next = Math.round(e.currentTarget.scrollLeft / w);
              if (next !== slide) setSlide(next);
            }}
          >
            {gallery.map((src, i) => (
              <div key={src + '-' + i} className="detail-slide">
                {!brokenImgs[src] ? (
                  <img
                    data-testid={i === 0 ? 'hero-photo' : undefined}
                    src={src}
                    alt={i === 0 ? p.name : `${p.name} photo ${i + 1}`}
                    draggable={false}
                    referrerPolicy="no-referrer"
                    onError={() => setBrokenImgs(prev => (prev[src] ? prev : { ...prev, [src]: true }))}
                    style={{ width:'100%', height:'100%', objectFit:'cover', display:'block' }}
                  />
                ) : (
                  <PhotoPlaceholder size={34} label="Photo coming soon"/>
                )}
              </div>
            ))}
          </div>
        ) : (
          <PhotoPlaceholder size={34} label="Photo coming soon"/>
        )}

        {gallery.length > 1 && (
          <>
            <button
              type="button"
              className="detail-nav prev"
              aria-label="Previous photo"
              disabled={slide <= 0}
              onClick={() => goToSlide(slide - 1)}
            >
              <ChevronLeft size={18}/>
            </button>
            <button
              type="button"
              className="detail-nav next"
              aria-label="Next photo"
              disabled={slide >= gallery.length - 1}
              onClick={() => goToSlide(slide + 1)}
            >
              <ChevronRight size={18}/>
            </button>
            <div className="detail-dots" role="tablist" aria-label="Photos">
              {gallery.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  role="tab"
                  aria-selected={i === slide}
                  aria-label={`Photo ${i + 1} of ${gallery.length}`}
                  className={'detail-dot' + (i === slide ? ' on' : '')}
                  onClick={() => goToSlide(i)}
                />
              ))}
            </div>
          </>
        )}

        <button type="button" className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back" style={{ position:'absolute', left:14, top:14, zIndex:5, background:'#fff' }}><ArrowLeft size={18}/></button>
        <div style={{ position:'absolute', right:14, top:14, zIndex:5, display:'flex', gap:8 }}>
          <button type="button" className="icon-btn" data-testid="share-btn" onClick={share} aria-label="Share" style={{ background:'#fff' }}><Share2 size={16}/></button>
          <button type="button" className="icon-btn" disabled={saving} onClick={toggleSave} aria-label={saved ? 'Remove from trip' : 'Save to trip'} style={{ background:'#fff', color:saved ? '#DC2626' : 'var(--ink)', opacity:saving ? .6 : 1 }}>
            <Heart size={16} fill={saved ? 'currentColor' : 'none'}/>
          </button>
        </div>

        {photos && (
          <span data-testid="photo-count" style={{ position:'absolute', left:14, bottom:14, display:'inline-flex', alignItems:'center', gap:5, background:'rgba(10,37,64,.62)', color:'#fff', borderRadius:8, padding:'4px 9px', fontSize:10.5, fontWeight:600 }}>
            <Camera size={11}/> {photos.length > 1 ? `${Math.min(slide + 1, photos.length)} / ${photos.length}` : '1 Photo'}
          </span>
        )}

        {addPhotosAvailable && !photosPending && (
          <button
            type="button"
            data-testid="add-photos-btn"
            onClick={openPhotoSheet}
            style={{ position:'absolute', right:14, bottom:34, display:'inline-flex', alignItems:'center', gap:6, background:'#fff', color:'var(--primary)', border:'none', borderRadius:999, padding:'9px 13px 9px 11px', fontSize:12.5, fontWeight:700, cursor:'pointer', boxShadow:'0 8px 22px -6px rgba(10,37,64,.45)' }}
          >
            <ImagePlus size={15}/> Add photos
          </button>
        )}

        {photosPending && (
          <span
            data-testid="photos-pending"
            style={{ position:'absolute', right:14, bottom:34, display:'inline-flex', alignItems:'center', gap:6, background:'rgba(255,255,255,.96)', color:'#8A5A00', borderRadius:999, padding:'8px 12px', fontSize:11.5, fontWeight:700, boxShadow:'0 8px 22px -8px rgba(10,37,64,.4)' }}
          >
            <Clock size={13}/> {pendingText(pendingPhotos.paths.length)}
          </span>
        )}

        {photoCredit && (
          <a
            data-testid="photo-credit"
            href={photoCredit}
            target="_blank"
            rel="noreferrer noopener"
            style={{ position:'absolute', right:14, bottom:14, background:'rgba(10,37,64,.62)', color:'#fff', borderRadius:8, padding:'4px 9px', fontSize:10.5, fontWeight:600, textDecoration:'none' }}
          >
            Photo: Wikimedia Commons
          </a>
        )}
      </div>

      <div className="pane" style={{ marginTop:14, paddingBottom:28 }}>
        {when && (
          <span style={{ display:'inline-flex', alignItems:'center', background:'#E7F0FE', color:'var(--primary)', borderRadius:999, padding:'4px 11px', fontSize:10.5, fontWeight:800, letterSpacing:.6, textTransform:'uppercase', marginBottom:7 }}>
            {when}
          </span>
        )}

        <h1 style={{ margin:0, fontSize:24, letterSpacing:'-.7px', lineHeight:1.2 }}>{p.name}</h1>

        <p style={{ margin:'5px 0 0', fontSize:12.5, color:'var(--ink)', display:'flex', alignItems:'center', gap:5, flexWrap:'wrap' }}>
          <MapPin size={13} color="var(--accent)"/>
          <span>{p.address || (p.hint ? p.hint + ', Pangasinan' : [p.town, 'Pangasinan'].filter(Boolean).join(', '))}</span>
          {km != null && <span style={{ color:'var(--muted-ink)' }}>• {formatDistance(km)} away</span>}
        </p>

        {(rating != null || topTag) && (
          <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginTop:9 }}>
            {rating != null && (
              <span style={{ display:'inline-flex', alignItems:'center', gap:5, fontSize:12.5, fontWeight:700 }}>
                <Star size={13} fill="var(--accent)" color="var(--accent)"/>
                {Number(rating).toFixed(1)}
                {reviewCount > 0 && <span style={{ fontWeight:500, color:'var(--muted-ink)', fontSize:11.5 }}>({reviewCount.toLocaleString()} reviews)</span>}
              </span>
            )}
            {topTag && (
              <span style={{ display:'inline-flex', alignItems:'center', gap:4, background:'#E7F0FE', color:'var(--primary)', borderRadius:999, padding:'4px 10px', fontSize:10.5, fontWeight:700 }}>
                {topTag}
              </span>
            )}
          </div>
        )}

        <div style={{ display:'flex', gap:10, marginTop:14 }}>
          <button
            className="chip"
            data-testid="directions-btn"
            style={{ flex:1, padding:12, display:'inline-flex', alignItems:'center', justifyContent:'center', gap:7, fontWeight:600 }}
            onClick={() => openDirections?.(p)}
          >
            <Navigation size={15}/> Directions
          </button>
          <button
            data-testid="save-trip-btn"
            disabled={saving}
            onClick={toggleSave}
            style={{ flex:1, minHeight:46, borderRadius:999, border:'none', background:saved ? 'var(--primary-strong)' : 'var(--primary)', color:'#fff', fontWeight:600, fontSize:14, display:'inline-flex', alignItems:'center', justifyContent:'center', gap:7, boxShadow:'0 8px 20px -10px rgba(22,103,217,.6)', opacity:saving ? .65 : 1 }}
          >
            {saved ? <CircleCheck size={17}/> : <CirclePlus size={17}/>} {saved ? 'Added to Trip' : 'Save to Trip'}
          </button>
        </div>

        <section style={{ marginTop:16, border:'1px solid #EDF1F7', borderRadius:16, padding:14 }}>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8 }}>
            <b style={{ fontSize:14.5 }}>About the Destination</b>
            {p.fees != null && (
              <span style={{ fontSize:10, fontWeight:800, letterSpacing:.7, color: isFree(p.fees) ? 'var(--primary)' : 'var(--muted-ink)', textTransform:'uppercase' }}>
                {isFree(p.fees) ? 'Free Entry' : feeLabel(p.fees)}
              </span>
            )}
          </div>
          <p style={{ margin:'9px 0 0', fontSize:13, lineHeight:1.6, color:'#475569' }}>
            {p.blurb || p.description || p.reason || p.peopleSay || 'A stop in Pangasinan; details coming from guides and visitor reviews.'}
          </p>
          {!when && p.dateLabel && (
            <div style={{ display:'flex', gap:16, marginTop:12, flexWrap:'wrap' }}>
              <span style={{ display:'inline-flex', alignItems:'center', gap:5, fontSize:11.5, color:'var(--muted-ink)' }}>
                <Clock size={13}/> {p.dateLabel}
              </span>
            </div>
          )}
        </section>

        {uniqueWhatToDo.length > 0 && (
          <section style={{ marginTop:16, border:'1px solid #EDF1F7', borderRadius:16, padding:14 }}>
            <b style={{ fontSize:14.5 }}>What to Do</b>
            <ul style={{ margin:'9px 0 0', paddingLeft:0, listStyle:'none', display:'grid', gap:8 }}>
              {uniqueWhatToDo.map(item => (
                <li key={item} style={{ display:'flex', gap:8, fontSize:12.5, lineHeight:1.55, color:'#475569' }}>
                  <CircleCheck size={14} style={{ flex:'0 0 14px', marginTop:2, color:'var(--primary)' }}/>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {uniqueCategories.length > 0 && (
          <section style={{ marginTop:16 }}>
            <b style={{ fontSize:14.5 }}>What to Expect</b>
            <div style={{ display:'flex', gap:10, marginTop:10, overflowX:'auto', scrollbarWidth:'none' }}>
              {uniqueCategories.slice(0, 3).map(c => {
                const Icon = iconFor(c);
                return (
                  <div key={c} style={{ flex:'0 0 104px', border:'1px solid #EDF1F7', borderRadius:14, padding:'14px 8px', display:'grid', placeItems:'center', gap:7, background:'#fff' }}>
                    <span style={{ width:34, height:34, borderRadius:'50%', background:'#EFF6FF', color:'var(--primary)', display:'grid', placeItems:'center' }}><Icon size={16}/></span>
                    <span style={{ fontSize:10.5, fontWeight:600, textAlign:'center', lineHeight:1.25 }}>{c}</span>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {visitorReviews.length > 0 && (
          <section style={{ marginTop:16 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8 }}>
              <b style={{ fontSize:14.5 }}>What visitors say</b>
              <span style={{ fontSize:10.5, color:'var(--muted-ink)' }}>{visitorReviews.length} {visitorReviews.length === 1 ? 'review' : 'reviews'}</span>
            </div>
            <p style={{ margin:'3px 0 0', fontSize:11, color:'var(--muted-ink)' }}>Collected from Google Maps, Trip.com and other review sites, not written by LakbAI travellers.</p>
            <div style={{ display:'grid', gap:10, marginTop:10 }}>
              {(showAllVisitorReviews ? visitorReviews : visitorReviews.slice(0, MAX_VISITOR_REVIEWS)).map((r, i) => (
                <article key={i} data-testid="visitor-review" style={{ border:'1px solid #EDF1F7', borderRadius:14, padding:12 }}>
                  <div style={{ display:'flex', alignItems:'center', gap:9 }}>
                    <span style={{ width:32, height:32, minWidth:32, borderRadius:'50%', background:'#EFF6FF', color:'var(--primary)', display:'grid', placeItems:'center' }}><User size={15}/></span>
                    <div style={{ flex:1, minWidth:0 }}>
                      <b style={{ fontSize:12.5, display:'block' }}>{r.source || 'Visitor'}</b>
                      {r.date && <span style={{ fontSize:10.5, color:'var(--muted-ink)' }}>{reviewDate(r.date)}</span>}
                    </div>
                    {r.rating ? (
                      <span style={{ display:'inline-flex', gap:1.5, color:'var(--accent)' }}>
                        {[1,2,3,4,5].map(n => <Star key={n} size={11} fill={n <= r.rating ? 'currentColor' : 'none'} strokeWidth={1.8}/>)}
                      </span>
                    ) : null}
                  </div>
                  <p style={{ margin:'8px 0 0', fontSize:12.5, lineHeight:1.55, color:'#475569', overflowWrap:'anywhere', wordBreak:'break-word' }}>{r.text}</p>
                </article>
              ))}
            </div>
            {visitorReviews.length > MAX_VISITOR_REVIEWS && !showAllVisitorReviews && (
              <button
                type="button"
                data-testid="visitor-reviews-more"
                onClick={() => setShowAllVisitorReviews(true)}
                style={{ marginTop:10, background:'none', border:'none', color:'var(--primary)', fontSize:12.5, fontWeight:600, padding:'6px 0', cursor:'pointer' }}
              >
                Show all {visitorReviews.length} reviews
              </button>
            )}
          </section>
        )}

        {reviews.length > 0 && (
          <section style={{ marginTop:16, border:'1px solid #EDF1F7', borderRadius:16, padding:14 }}>
            <div style={{ display:'flex', alignItems:'flex-start', justifyContent:'space-between', gap:10 }}>
              <div>
                <b style={{ fontSize:14.5 }}>Guest Ratings</b>
                <p style={{ margin:'3px 0 0', fontSize:11, color:'var(--muted-ink)' }}>Based on {reviews.length} verified {reviews.length === 1 ? 'visit' : 'visits'}</p>
              </div>
              <div style={{ textAlign:'right' }}>
                <div style={{ fontSize:26, fontWeight:600, lineHeight:1, color:'var(--primary)', fontFamily:'var(--font-display)', letterSpacing:'-.02em' }}>{guestRating != null ? guestRating.toFixed(1) : '-'}</div>
                <div style={{ display:'inline-flex', gap:1.5, marginTop:4, color:'var(--accent)' }}>
                  {[1,2,3,4,5].map(n => <Star key={n} size={11} fill={guestRating != null && n <= Math.round(guestRating) ? 'currentColor' : 'none'} strokeWidth={1.8}/>)}
                </div>
              </div>
            </div>
            <div style={{ display:'grid', gap:5, marginTop:12 }}>
              {distribution.map(d => (
                <div key={d.n} style={{ display:'flex', alignItems:'center', gap:8 }}>
                  <span style={{ fontSize:10.5, color:'var(--muted-ink)', width:8 }}>{d.n}</span>
                  <span style={{ flex:1, height:6, borderRadius:999, background:'#EFF2F7', overflow:'hidden' }}>
                    <span style={{ display:'block', height:'100%', width:d.pct + '%', background:'var(--primary)', borderRadius:999 }}/>
                  </span>
                  <span style={{ fontSize:10, color:'var(--muted-ink)', width:30, textAlign:'right' }}>{d.pct}%</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <section style={{ marginTop:16 }}>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between' }}>
            <b style={{ fontSize:14.5 }}>Reviews {reviews.length ? `(${reviews.length})` : ''}</b>
          </div>

          {u && (
            <form data-testid="review-form" onSubmit={submitReview} style={{ marginTop:10, border:'1px solid #EDF1F7', borderRadius:14, padding:12, display:'grid', gap:10 }}>
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8 }}>
                <span style={{ fontSize:12.5, fontWeight:600 }}>Rate this place</span>
                <div style={{ display:'inline-flex', gap:4 }} role="group" aria-label="Rating">
                  {[1,2,3,4,5].map(n => (
                    <button
                      key={n}
                      type="button"
                      data-testid={`review-star-${n}`}
                      aria-label={`${n} ${n === 1 ? 'star' : 'stars'}`}
                      aria-pressed={n <= reviewScore}
                      disabled={submittingReview}
                      onClick={() => setReviewScore(n)}
                      style={{ background:'none', border:'none', padding:2, cursor:'pointer', color:'var(--accent)' }}
                    >
                      <Star size={18} fill={n <= reviewScore ? 'currentColor' : 'none'} strokeWidth={1.8}/>
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                data-testid="review-text"
                ref={reviewBoxRef}
                className="review-input"
                rows={3}
                placeholder="Share a quick tip or what it was like (optional)"
                value={reviewText}
                disabled={submittingReview}
                onChange={e => setReviewText(e.target.value)}
                style={{ width:'100%', border:'1px solid #E2E8F0', borderRadius:10, padding:'10px 12px', fontSize:12.5, fontFamily:'inherit', lineHeight:1.55, resize:'none', boxSizing:'border-box', minHeight:96, maxHeight:220, overflowWrap:'anywhere', wordBreak:'break-word' }}
              />
              <button
                type="submit"
                data-testid="submit-review"
                className="primary-btn"
                disabled={submittingReview}
                style={{ minHeight:38, fontSize:13, width:'auto', justifySelf:'start', padding:'0 18px', opacity:submittingReview ? .65 : 1 }}
              >
                {submittingReview ? 'Posting...' : 'Post Review'}
              </button>
            </form>
          )}

          <div style={{ display:'grid', gap:10, marginTop:10 }}>
            {reviews.length ? (showAllReviews ? reviews : reviews.slice(0, MAX_REVIEWS)).map(r => (
              <article key={r.id} style={{ border:'1px solid #EDF1F7', borderRadius:14, padding:12 }}>
                <div style={{ display:'flex', alignItems:'center', gap:9 }}>
                  <span style={{ width:32, height:32, minWidth:32, borderRadius:'50%', background:'#EFF2F7', color:'#94A3B8', display:'grid', placeItems:'center' }}><User size={15}/></span>
                  <div style={{ flex:1, minWidth:0 }}>
                    <b style={{ fontSize:12.5, display:'block' }}>Traveler</b>
                    <span style={{ fontSize:10.5, color:'var(--muted-ink)' }}>{r.created_at ? new Date(r.created_at).toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' }) : 'just now'}</span>
                  </div>
                  <span style={{ display:'inline-flex', gap:1.5, color:'var(--accent)' }}>
                    {[1,2,3,4,5].map(n => <Star key={n} size={11} fill={n <= r.score ? 'currentColor' : 'none'} strokeWidth={1.8}/>)}
                  </span>
                </div>
                {r.text && <p style={{ margin:'8px 0 0', fontSize:12.5, lineHeight:1.55, color:'#475569', overflowWrap:'anywhere', wordBreak:'break-word' }}>{r.text}</p>}
              </article>
            )) : <p style={{ fontSize:12.5, color:'var(--muted-ink)', margin:0 }}>No reviews yet. Be the first to share what it was like.</p>}
          </div>
          {reviews.length > MAX_REVIEWS && !showAllReviews && (
            <button
              type="button"
              data-testid="reviews-more"
              onClick={() => setShowAllReviews(true)}
              style={{ marginTop:10, background:'none', border:'none', color:'var(--primary)', fontSize:12.5, fontWeight:600, padding:'6px 0', cursor:'pointer' }}
            >
              Show all {reviews.length} reviews
            </button>
          )}
        </section>

        {(p.sources || []).length > 0 && (
          <section style={{ marginTop:16 }}>
            <div className="label" style={{ margin:'0 0 6px' }}>Sources</div>
            <ul style={{ fontSize:11.5, color:'var(--muted-ink)', margin:0, paddingLeft:18 }}>
              {p.sources.map(s => {
                const href = safeExternalUrl(s);
                const label = s.length > 60 ? s.slice(0, 60) + '…' : s;
                return (
                  <li key={s}>
                    {href
                      ? <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>
                      : <span data-testid="source-inert">{label}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      {photoSheetOpen && (
        <div
          data-testid="add-photos-sheet"
          className="photo-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Add photos"
          onClick={closePhotoSheet}
        >
          <div className="photo-sheet" onClick={e => e.stopPropagation()}>
            <div className="photo-sheet-head">
              <div className="photo-sheet-grab"/>
              <div className="photo-sheet-title">
                <div style={{ minWidth:0 }}>
                  <h2>Add photos</h2>
                  <p className="photo-sheet-place">{p.name}</p>
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:6, flex:'0 0 auto' }}>
                  <span style={{ fontSize:11, fontWeight:700, color:'var(--muted-ink)' }}>{pickedPhotos.length} / {MAX_PHOTOS}</span>
                  <button type="button" className="photo-sheet-close" onClick={closePhotoSheet} aria-label="Close">
                    <X size={16}/>
                  </button>
                </div>
              </div>
            </div>

            <div className="photo-sheet-body">
              <div className="photo-slots">
                {pickedPhotos.map((item, i) => (
                  <div key={(item.url || 'selected') + i} className="photo-slot">
                    {item.url && <img src={item.url} alt={`Selected photo ${i + 1}`}/>}
                    <button
                      type="button"
                      className="photo-slot-x"
                      data-testid={`remove-photo-${i}`}
                      onClick={() => removePicked(i)}
                      aria-label={`Remove photo ${i + 1}`}
                    >
                      <X size={13}/>
                    </button>
                  </div>
                ))}
                {pickedPhotos.length < MAX_PHOTOS && (
                  <button
                    type="button"
                    className="photo-slot is-add"
                    data-testid="add-more-photos"
                    onClick={() => photoInputRef.current?.click()}
                  >
                    <ImagePlus size={20}/>
                    <span>Add photo</span>
                  </button>
                )}
                {Array.from({ length: Math.max(0, MAX_PHOTOS - pickedPhotos.length - 1) }).map((_, i) => (
                  <div key={'empty-' + i} className="photo-slot is-empty" aria-hidden="true"/>
                ))}
              </div>

              <p className="photo-sheet-helper">Up to {MAX_PHOTOS} photos · JPEG, PNG or WebP · 5 MB each</p>

              <div className="photo-sheet-notice">
                <ShieldCheck size={16} style={{ flex:'0 0 16px', color:'var(--primary)', marginTop:1 }}/>
                <p>
                  <b>Photos are reviewed before they appear.</b> An admin checks them first, so the place stays trustworthy.
                </p>
              </div>

              {photoError && (
                <p data-testid="photo-error" role="alert" className="photo-sheet-error">{photoError}</p>
              )}
            </div>

            <input
              ref={photoInputRef}
              data-testid="place-photo-input"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={pickPhotos}
              style={{ display:'none' }}
            />

            <div className="photo-sheet-foot">
              <button
                type="button"
                data-testid="submit-photos"
                onClick={sendPhotos}
                disabled={photoBusy || !pickedPhotos.length}
                className="photo-sheet-submit"
              >
                {photoBusy ? 'Sending...' : 'Submit for review'}
              </button>
              <p className="photo-sheet-fine">By submitting, you confirm these are photos you took.</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

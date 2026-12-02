import { useEffect, useState } from 'react';
import {
  ArrowLeft, Share2, Heart, Camera, MapPin, Star, Navigation, CirclePlus, CircleCheck,
  Clock, Waves, UtensilsCrossed, Music, Mountain, Landmark, User,
} from 'lucide-react';
import { saveFavorite, removeFavorite, listFavorites, listPlaceReviews, postReview } from '../store.js';
import { fetchCatalogue } from '../catalogue.js';
import { placeImage, mapboxToken } from '../staticMap.js';
import { useAuth } from '../AuthContext.jsx';
import { dateRange, bannerDate } from '../festival.js';
import { feeLabel } from '../filters.js';
import { haversineKm, formatDistance } from '../geo.js';
import { PhotoPlaceholder } from '../ui.jsx';
import { safeExternalUrl } from '../extLinks.js';
import { shareUrl } from '../siteLinks.js';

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
  const p = freshPhotoData ? { ...(place || {}), ...freshPhotoData } : (place || {});
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reviews, setReviews] = useState([]);
  const [showAllVisitorReviews, setShowAllVisitorReviews] = useState(false);
  const [showAllReviews, setShowAllReviews] = useState(false);
  const [reviewScore, setReviewScore] = useState(5);
  const [reviewText, setReviewText] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const km = hasFix && Number.isFinite(coords?.lng) && Number.isFinite(coords?.lat)
    ? haversineKm(coords.lng, coords.lat, p.lng, p.lat)
    : null;
  const photos = (p.photos && p.photos.length) ? p.photos : (p.photo ? [p.photo] : null);
  // Scraped visitor reviews travel with a place from the dataset. They are not
  // ours and not the traveller's, so they render in their own labelled section.
  const visitorReviews = Array.isArray(p.visitorReviews) ? p.visitorReviews : [];
  // U14-A: a place that only has a location still gets a real image: its static map.
  const heroPhoto = placeImage(p, mapboxToken(), { width: 600, height: 340 });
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
    try {
      if (navigator.share) { await navigator.share({ title: p.name, url }); return; }
      await navigator.clipboard.writeText(url);
      showToast('Link copied');
    } catch { /* user cancelled the share sheet */ }
  }

  return (
    <div style={{ flex:1, overflowY:'auto', background:'#fff' }}>
      <div style={{ position:'relative', height:250 }}>
        {heroPhoto && !brokenImgs[heroPhoto]
          ? (
            <img
              data-testid="hero-photo"
              src={heroPhoto}
              alt={p.name}
              referrerPolicy="no-referrer"
              onError={() => setBrokenImgs(prev => (prev[heroPhoto] ? prev : { ...prev, [heroPhoto]: true }))}
              style={{ width:'100%', height:'100%', objectFit:'cover' }}
            />
          )
          : <PhotoPlaceholder size={34} label="Photo coming soon"/>}

        <button className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back" style={{ position:'absolute', left:14, top:14, background:'#fff' }}><ArrowLeft size={18}/></button>
        <div style={{ position:'absolute', right:14, top:14, display:'flex', gap:8 }}>
          <button className="icon-btn" onClick={share} aria-label="Share" style={{ background:'#fff' }}><Share2 size={16}/></button>
          <button className="icon-btn" disabled={saving} onClick={toggleSave} aria-label={saved ? 'Remove from trip' : 'Save to trip'} style={{ background:'#fff', color:saved ? '#DC2626' : 'var(--ink)', opacity:saving ? .6 : 1 }}>
            <Heart size={16} fill={saved ? 'currentColor' : 'none'}/>
          </button>
        </div>

        {photos && (
          <span data-testid="photo-count" style={{ position:'absolute', left:14, bottom:14, display:'inline-flex', alignItems:'center', gap:5, background:'rgba(10,37,64,.62)', color:'#fff', borderRadius:8, padding:'4px 9px', fontSize:10.5, fontWeight:600 }}>
            <Camera size={11}/> {photos.length} {photos.length === 1 ? 'Photo' : 'Photos'}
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
          {(when || p.dateLabel) && (
            <div style={{ display:'flex', gap:16, marginTop:12, flexWrap:'wrap' }}>
              <span style={{ display:'inline-flex', alignItems:'center', gap:5, fontSize:11.5, color:'var(--muted-ink)' }}>
                <Clock size={13}/> {when || p.dateLabel}
              </span>
            </div>
          )}
        </section>

        {(p.whatToDo || []).length > 0 && (
          <section style={{ marginTop:16, border:'1px solid #EDF1F7', borderRadius:16, padding:14 }}>
            <b style={{ fontSize:14.5 }}>What to Do</b>
            <ul style={{ margin:'9px 0 0', paddingLeft:0, listStyle:'none', display:'grid', gap:8 }}>
              {p.whatToDo.map(item => (
                <li key={item} style={{ display:'flex', gap:8, fontSize:12.5, lineHeight:1.55, color:'#475569' }}>
                  <CircleCheck size={14} style={{ flex:'0 0 14px', marginTop:2, color:'var(--primary)' }}/>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {(p.categories || []).length > 0 && (
          <section style={{ marginTop:16 }}>
            <b style={{ fontSize:14.5 }}>What to Expect</b>
            <div style={{ display:'flex', gap:10, marginTop:10, overflowX:'auto', scrollbarWidth:'none' }}>
              {(p.categories || []).slice(0, 3).map(c => {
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
                  <p style={{ margin:'8px 0 0', fontSize:12.5, lineHeight:1.55, color:'#475569' }}>{r.text}</p>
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
                rows={2}
                placeholder="Share a quick tip or what it was like (optional)"
                value={reviewText}
                disabled={submittingReview}
                onChange={e => setReviewText(e.target.value)}
                style={{ width:'100%', border:'1px solid #E2E8F0', borderRadius:10, padding:'8px 10px', fontSize:12.5, fontFamily:'inherit', resize:'vertical', boxSizing:'border-box' }}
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
                {r.text && <p style={{ margin:'8px 0 0', fontSize:12.5, lineHeight:1.55, color:'#475569' }}>{r.text}</p>}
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
    </div>
  );
}

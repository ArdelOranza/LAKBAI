import { Component, Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { AuthProvider, useAuth } from './AuthContext.jsx';
import { Toast, TabBar, PrimaryBtn, TextField, useAutoToast } from './ui.jsx';
import Logo from './logo.jsx';
import { loadPrefs } from './prefs.js';
import { clearHomeCache } from './homeCache.js';
import { flushOutbox, clearLocalPlans } from './store.js';
import { sessionClear } from './sessionCache.js';
import { friendlyAuthError } from './authErrors.js';
import { nextFix } from './geo.js';
import { tabFromSearch } from './deepLink.js';
import { bustCatalogueCache } from './catalogue.js';
import { bustSpotsCache } from './spots.js';
import { warmUp } from './warmup.js';
import PullToRefresh from './PullToRefresh.jsx';
import Splash from './screens/Splash.jsx';
import SignUp from './screens/SignUp.jsx';
import LogIn from './screens/LogIn.jsx';
import Preferences from './screens/Preferences.jsx';
import HomeTab from './screens/Home.jsx';
import MapTab from './screens/MapTab.jsx';
import ChatTab from './screens/ChatTab.jsx';
import SavedTab from './screens/SavedTab.jsx';
import ProfileTab from './screens/Profile.jsx';
import ProfileEdit from './screens/ProfileEdit.jsx';
import SearchResults from './screens/SearchResults.jsx';
import Browse from './screens/Browse.jsx';
import Events from './screens/Events.jsx';
import PlaceDetail from './screens/PlaceDetail.jsx';
import Emergency from './screens/Emergency.jsx';
import Itineraries from './screens/Itineraries.jsx';
import MyReviews from './screens/MyReviews.jsx';
import MySubmissions from './screens/MySubmissions.jsx';
import ItineraryView from './screens/ItineraryView.jsx';
import RouteSheet from './screens/RouteSheet.jsx';
import { askPrompt } from './askPrompt.js';

// DEMO LOCATION: with no GPS fix yet, the app pretends the traveller is in
// Urdaneta City so the map, distances and nearby results have a real anchor.
// Revert to the province centre ({ lng: 120.23, lat: 16.03 }) after the demo.
export const FALLBACK_CENTER = { lng: 120.571, lat: 15.976 };

// A live touring fix wants precision; a fallback is better than nothing when
// the browser refuses high accuracy (desktop Wi-Fi, indoor cell towers).
const GEO_HIGH = { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 };
const GEO_LOW = { enableHighAccuracy: false, timeout: 20000, maximumAge: 60000 };

export class ScreenErrorBoundary extends Component {
  constructor(props){ super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error){ return { error }; }
  componentDidCatch(error){ console.error('Screen failed to render:', error); }
  componentDidUpdate(prevProps){
    // A tab or stack change must retry the screen. Without this, one crash
    // locked the whole shell on the fallback until "Back to home" was tapped.
    if (this.state.error && prevProps.resetKey !== this.props.resetKey){
      this.setState({ error: null });
    }
  }
  render(){
    if (this.state.error){
      return (
        <div style={{ flex:1, display:'grid', placeItems:'center', padding:24 }}>
          <div style={{ maxWidth:320, textAlign:'center' }}>
            <h1 style={{ fontSize:20 }}>This screen couldn’t load</h1>
            <p style={{ color:'var(--muted-ink)', fontSize:14 }}>Give it another go below - the rest of the app still works.</p>
            <button type="button" onClick={() => { this.setState({ error: null }); this.props.onReset?.(); }}>Back to home</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App(){
  return <AuthProvider><Shell/></AuthProvider>;
}

function Shell(){
  const { user, loading, recovery, authError, clearAuthError, updatePassword, clearRecovery, signOut } = useAuth();
  const [tab, setTab] = useState('home');
  const [stack, setStack] = useState([]);
  const [authStage, setAuthStage] = useState(null);   // 'signup' | 'login' override while no session yet
  const [authNotice, setAuthNotice] = useState(null); // { text, email } hand-off from Sign Up
  const [prefsStage, setPrefsStage] = useState(false); // onboarding overlay after first signup
  const [toast, setToast] = useAutoToast(4000); // every toast self-dismisses
  const [coords, setCoords] = useState(FALLBACK_CENTER);
  // Last accepted fix, kept outside state so watch/one-shot callbacks share the
  // same smoothing history.
  const bestFixRef = useRef(null);
  // Track previous signed-in user id so initial !user mount never wipes PWA ?tab= deep links.
  const prevUserRef = useRef(user?.id || null);
  // In-app driving guidance replaces the old google.com/maps tab hand-off, so
  // one sheet lives above every screen and any of them can open it.
  const [routePlace, setRoutePlace] = useState(null);
  // Bumped by pull-to-refresh so the current screen re-mounts and re-fetches.
  const [refreshKey, setRefreshKey] = useState(0);
  // Subtle directional motion hint for screen transitions ('tab' | 'push' | 'pop' | 'refresh').
  const [navMotion, setNavMotion] = useState('tab');
  // A draft handed to the Chat tab by a place's "Ask LakbAI" button. Consumed
  // (cleared) by ChatTab once it has filled the box.
  const [chatAsk, setChatAsk] = useState(null);
  const openDirections = place => { if (place) setRoutePlace(place); };
  const push = view => { setNavMotion('push'); setStack(s => [...s, view]); };
  const pop = () => { setNavMotion('pop'); setStack(s => s.slice(0, -1)); };
  const showToast = (text, kind = 'ok', detail) => setToast({ text, kind, detail });
  // Pull-to-refresh: clear cached feeds & place lists, wake the API + pull
  // fresh admin photos, then re-mount the screen so it re-fetches. Never rejects.
  const refreshApp = async () => {
    // Network-first: only drop cached home feed after warmUp runs so pulling to
    // refresh while offline never wipes the last good offline catalogue.
    const fresh = await warmUp().catch(() => []);
    if (Array.isArray(fresh) && fresh.length) {
      clearHomeCache(user);
    }
    setNavMotion('refresh');
    setRefreshKey(k => k + 1);
  };

  const acceptFix = useCallback(pos => {
    const { longitude, latitude, accuracy } = pos?.coords || {};
    const next = nextFix(bestFixRef.current, { lng: longitude, lat: latitude, accuracy }, Date.now());
    // The filter returns the previous fix unchanged when this reading is vague
    // or an impossible jump, so the dot never lies about the position.
    if (!next || next === bestFixRef.current) return;
    bestFixRef.current = next;
    setCoords({ lng: next.lng, lat: next.lat, accuracy: next.accuracy });
  }, []);

  // Screens call this when the traveler taps Locate / Use my location. It also
  // retries with a low-accuracy request after a timeout or unavailable error,
  // which is how desktop Wi-Fi and indoor cell fixes arrive at all.
  const requestFix = useCallback(() => {
    const geo = navigator.geolocation;
    if (typeof geo?.getCurrentPosition !== 'function') return false;
    geo.getCurrentPosition(acceptFix, err => {
      if (err?.code === 1) return; // permission denied: retrying cannot help
      geo.getCurrentPosition(acceptFix, () => {}, GEO_LOW);
    }, GEO_HIGH);
    return true;
  }, [acceptFix]);

  // Signing in from a deep link can fail after the traveler already left the
  // app (the Custom Tab closed on an error, or the URL is not allowlisted).
  // Say why instead of dropping them on the signed-out screens unexplained.
  useEffect(() => {
    if (!authError) return;
    setToast({ text: authError, kind: 'error' });
    clearAuthError();
  }, [authError, clearAuthError]);

  // PWA app shortcuts open `/?tab=map` etc. Land on that tab, then strip the
  // query so a refresh (and the browser history) stays clean.
  useEffect(() => {
    const t = tabFromSearch(window.location.search);
    if (!t) return;
    setTab(t);
    try { window.history.replaceState(null, '', window.location.pathname + window.location.hash); } catch { /* file:// etc. */ }
  }, []);

  // Boot work: wake a sleeping API and pull the latest admin photos onto the
  // device before the traveler asks for anything. Fire-and-forget: the UI is
  // never gated on it (a cold Render instance can take ~30-60s to answer).
  useEffect(() => { warmUp().catch(() => {}); }, []);

  useEffect(() => {
    if (!user) return undefined;
    flushOutbox(user).catch(() => {});
    const onOnline = () => { flushOutbox(user).catch(() => {}); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const prev = prevUserRef.current;
    const cur = user?.id || null;
    prevUserRef.current = cur;
    if (prev && !cur) {
      try {
        clearHomeCache({ id: prev });
        clearLocalPlans({ id: prev });
        localStorage.removeItem(`lakbai.chat:${prev}`);
        localStorage.removeItem(`lakbai.prefs:${prev}`);
        localStorage.removeItem(`lakbai.prefsSeen:${prev}`);
      } catch { /* storage blocked */ }
      sessionClear();
      setStack([]);
      setTab('home');
      setPrefsStage(false);
      setRoutePlace(null);
    }
  }, [user?.id]);

  useEffect(() => {  // LIVE touring GPS (high-accuracy, smoothed, accuracy-gated)
    // 'geolocation' in navigator can be true while geolocation itself is null
    // (test DOMs, hardened browsers), so require the callable API.
    const geo = navigator.geolocation;
    if (typeof geo?.watchPosition !== 'function') return;
    let highId = null;
    let lowId = null;
    let stopped = false;

    const startLowWatch = () => {
      if (stopped || lowId != null) return;
      lowId = geo.watchPosition(acceptFix, () => {}, GEO_LOW);
      geo.getCurrentPosition?.(acceptFix, () => {}, GEO_LOW);
    };
    const onErr = err => {
      // Permission denied cannot be fixed by asking again. A timeout or an
      // unavailable high-accuracy fix often succeeds at low accuracy.
      if (err?.code !== 1) startLowWatch();
    };
    const startHigh = () => {
      if (stopped || highId != null) return;
      highId = geo.watchPosition(acceptFix, onErr, GEO_HIGH);
      // Fire a fresh fix now so the dot lands quickly instead of waiting for
      // the first watchPosition tick (often a stale cached value).
      geo.getCurrentPosition?.(acceptFix, onErr, GEO_HIGH);
    };

    startHigh();
    const onHide = () => {  // battery: no GPS while backgrounded
      if (document.hidden){
        if (highId != null) geo.clearWatch(highId);
        if (lowId != null) geo.clearWatch(lowId);
        highId = null;
        lowId = null;
      } else {
        startHigh();
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      stopped = true;
      if (highId != null) geo.clearWatch(highId);
      if (lowId != null) geo.clearWatch(lowId);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [acceptFix]);

  // first real session -> preferences onboarding once (unless already filled
  // locally OR remotely: a fresh device must still see the cloud's chips).
  useEffect(() => {
    if (!user || prefsStage || recovery) return;
    try { if (localStorage.getItem(`lakbai.prefsSeen:${user.id}`)) return; } catch { /* storage blocked */ }
    let alive = true;
    loadPrefs(user)
      .then(p => {
        if (!alive) return;
        if ((p?.preferences || []).length > 0) {
          try { try { localStorage.setItem(`lakbai.prefsSeen:${user.id}`, '1'); } catch { /* storage full */ } } catch { /* storage full */ }
        } else {
          setPrefsStage(true);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [user?.id, recovery]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every screen render (loading, recovery, auth gates, tabs, stacked screens)
  // goes through this guard: one bad screen must degrade to a fallback for that
  // screen only, never a dead app shell.
  const reset = () => { setStack([]); setTab('home'); setPrefsStage(false); setAuthStage(null); setRoutePlace(null); setChatAsk(null); };
  // Changing tab/stack/refresh retries a screen that had crashed. The key
  // remounts a boundary whose subtree identity changed (e.g. the route sheet).
  const resetKey = `${tab}:${stack.length}:${stack[stack.length - 1]?.name || ''}:${refreshKey}`;
  const guard = (children, key, onReset = reset) => (
    <ScreenErrorBoundary key={key} onReset={onReset} resetKey={resetKey}>{children}</ScreenErrorBoundary>
  );
  const wrapSignedOut = (content, stageKey) => (
    <Fragment>
      <Toast toast={toast} onClose={() => setToast(null)} />
      <div key={stageKey} className="screen-stage stage-fade">
        {content}
      </div>
    </Fragment>
  );

  if (loading) return guard(
    <main className="boot-loading" data-testid="boot-loading" aria-busy="true">
      {/* The gradient base paints instantly; the photo fades over it so a slow
          decode never shows a blank white page. */}
      <img className="boot-photo" src="/intro-hundred-islands.jpg" alt="" aria-hidden="true" fetchPriority="high" decoding="async"/>
      <div className="boot-veil" aria-hidden="true"/>
      <div className="boot-content">
        <div className="boot-brand">
          <Logo size={64}/>
          <div>
            <img className="boot-wordmark" src="/lakbai-wordmark.png" alt="LakbAI"/>
            <div className="boot-tagline">Lakbai, smarter, not harder.</div>
          </div>
        </div>
        <div className="boot-progress" data-testid="boot-progress" role="progressbar" aria-label="Loading LakbAI" aria-valuetext="Loading"><span/></div>
        <p className="boot-text">Loading Lakbai…</p>
      </div>
    </main>
  );

  // Password-reset recovery: the reset link mints a real session. Don't
  // drop the traveler into the app; ask for a new password first.
  if (recovery) return wrapSignedOut(guard(
    <SetPassword onDone={() => { clearRecovery(); setPrefsStage(false); }} updatePassword={updatePassword}/>
  )); // recovery exit must also drop a stranded onboarding state

  const prefsOnce = checked => (
    <Preferences
      showToast={showToast}
      onContinue={() => { if (user) try { localStorage.setItem(`lakbai.prefsSeen:${user.id}`, '1'); } catch { /* storage full */ } setPrefsStage(false); checked && checked(); }}
    />
  );

  if (!user){
    if (authStage === 'signup') return wrapSignedOut(guard(
      <SignUp
        onAuthed={(stage, detail, email) => {
          // Supabase needs the signup email confirmed before the first login. Send
          // the traveler to Log In with the reason (and their email, so "Resend"
          // works straight away) instead of dropping them back on the intro.
          if (stage === 'confirm') {
            setAuthNotice({ text: detail || 'Check your email to confirm your account, then log in.', email: email || '' });
            setAuthStage('login');
            return;
          }
          setAuthNotice(null);
          setAuthStage(null);
        }}
        onSwitchToLogin={() => { setAuthNotice(null); setAuthStage('login'); }}
        onBack={() => { setAuthNotice(null); setAuthStage(null); }}
      />
    ), 'auth-signup');
    if (authStage === 'login') return wrapSignedOut(guard(
      <LogIn
        notice={authNotice?.text}
        defaultEmail={authNotice?.email}
        onAuthed={() => { setAuthNotice(null); setAuthStage(null); }}
        onSwitchToSignup={() => { setAuthNotice(null); setAuthStage('signup'); }}
        onBack={() => { setAuthNotice(null); setAuthStage(null); }}
      />
    ), 'auth-login');
    return wrapSignedOut(guard(
      <Splash
        onGetStarted={() => { setAuthNotice(null); setAuthStage('signup'); }}
        onLogIn={() => { setAuthNotice(null); setAuthStage('login'); }}
      />
    ), 'auth-splash');
  }
  if (prefsStage) return wrapSignedOut(guard(prefsOnce(() => setStack([]))), 'prefs-onboarding');

  // A tab tap must clear the stack, otherwise a tab change while a detail is
  // open is invisible (stuck on the old detail). Screens call setTab directly,
  // so route every tab change through this wrapper.
  const switchTab = t => { setNavMotion('tab'); setStack([]); setTab(t); };
  // "Ask LakbAI" on a place: open the Chat tab with a draft about that place.
  const askLakbAI = spot => {
    const draft = askPrompt(spot);
    if (!draft) return;
    setChatAsk(draft);
    switchTab('chat');
  };
  // Logout must drop all navigation state, or the next user sees the previous
  // user's detail/plan screens and stale prefs.
  const doSignOut = async () => {
    try { await signOut(); } catch { /* already signed out */ }
    // The feed is account data: a shared device must not show it after logout.
    clearHomeCache(user);
    clearLocalPlans?.(user);
    sessionClear?.();
    setStack([]); setTab('home'); setPrefsStage(false); setRoutePlace(null); setAuthStage(null); setAuthNotice(null); setChatAsk(null);
  };
  const top = stack[stack.length - 1];
  const hasFix = !(coords.lng === FALLBACK_CENTER.lng && coords.lat === FALLBACK_CENTER.lat);
  const screenProps = { coords, hasFix, push, pop, showToast, setTab: switchTab, user, signOut: doSignOut, openDirections, requestFix, askLakbAI };
  let body;
  if (top?.name === 'search') body = <SearchResults query={top.query} {...screenProps}/>;
  else if (top?.name === 'browse') body = <Browse kind={top.kind} {...screenProps}/>;
  else if (top?.name === 'events') body = <Events {...screenProps}/>;
  else if (top?.name === 'detail') body = <PlaceDetail place={top.place} {...screenProps}/>;
  else if (top?.name === 'emergency') body = <Emergency {...screenProps}/>;
  else if (top?.name === 'prefs-edit') body = <Preferences onBack={pop} onContinue={pop} showToast={showToast}/>;
  else if (top?.name === 'profileEdit') body = <ProfileEdit {...screenProps}/>;
  else if (top?.name === 'itineraries') body = <Itineraries {...screenProps}/>;
  else if (top?.name === 'myReviews') body = <MyReviews {...screenProps}/>;
  else if (top?.name === 'mySubmissions') body = <MySubmissions {...screenProps}/>;
  else if (top?.name === 'itinerary') body = <ItineraryView plan={top.plan} {...screenProps}/>;
  else if (tab === 'home') body = <HomeTab {...screenProps}/>;
  else if (tab === 'map') body = <MapTab {...screenProps}/>;
  else if (tab === 'chat') body = <ChatTab {...screenProps} ask={chatAsk} onAskUsed={() => setChatAsk(null)} />;
  else if (tab === 'saved') body = <SavedTab {...screenProps}/>;
  else body = <ProfileTab {...screenProps}/>;

  return (
    <div data-testid="app" style={{ display:'flex', flexDirection:'column', height:'100%', overflow:'hidden' }}>
      <Toast toast={toast} onClose={() => setToast(null)} />
      {guard(
        <PullToRefresh enabled={!stack.length && tab !== 'map'} onRefresh={refreshApp}>
          <div
            key={`${stack.length ? 's:' + stack.length + ':' + (top?.name || '') : 't:' + tab}:${refreshKey}`}
            className={
              'screen-stage ' + (
                !stack.length && tab === 'map'
                  ? 'stage-fade'
                  : navMotion === 'push'
                    ? 'stage-push'
                    : navMotion === 'pop'
                      ? 'stage-pop'
                      : navMotion === 'refresh'
                        ? 'stage-refresh'
                        : 'stage-tab'
              )
            }
          >
            {body}
          </div>
        </PullToRefresh>
      )}
      {!stack.length && <TabBar tab={tab} onTab={switchTab} />}
      {routePlace && guard(
        <RouteSheet
          place={routePlace}
          coords={coords}
          hasFix={hasFix}
          requestFix={requestFix}
          onClose={() => setRoutePlace(null)}
        />,
        'route:' + (routePlace.id || routePlace.name || ''),
        () => setRoutePlace(null),
      )}
    </div>
  );
}

// Minimal set-new-password step for a recovery session. Reuses the same
// card styling as LogIn/SignUp without a full account-recovery UI.
function SetPassword({ onDone, updatePassword }){
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState({ pw:false, confirm:false });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const LABEL = { display:'block', fontSize:12, fontWeight:600, margin:'16px 0 6px' };
  const CARD = { background:'#FFFFFF', borderRadius:'28px 28px 0 0', padding:'28px 24px 32px', marginTop:'-24px' };

  // Enter submits the form (no <form>, so wire it explicitly).
  const onEnter = e => { if (e.key === 'Enter'){ e.preventDefault(); submit(); } };
  async function submit(){
    if (busy) return;
    if (String(pw || '').length < 8) { setErr('Password must be at least 8 characters.'); return; }
    if (pw !== confirm) { setErr('Passwords do not match.'); return; }
    setBusy(true); setErr(null);
    let res;
    try { res = await updatePassword(pw); }
    catch (e) { res = { error: friendlyAuthError(String(e?.message || e)) }; }
    finally { setBusy(false); }
    if (res.error) { setErr(res.error); return; }
    onDone?.(); // session already cleared in AuthContext; land on Splash/Log In
  }

  return (
    <main style={{ flex:1, overflowY:'auto', background:'#F7FAFF' }}>
      <div style={{ display:'grid', placeItems:'center', padding:'44px 0 28px' }}><Logo size={72}/></div>
      <section style={CARD}>
        <h1 style={{ textAlign:'center' }}>Set a New Password</h1>
        <p style={{ textAlign:'center', color:'var(--muted-ink)', fontSize:14 }}>Choose a new password for your account.</p>
        <label style={LABEL} htmlFor="set-password-input">New Password</label>
        <TextField
          id="set-password-input"
          testid="set-password"
          type={show.pw ? 'text' : 'password'}
          autoComplete="new-password"
          value={pw}
          onChange={e => { setPw(e.target.value); setErr(null); }}
          onKeyDown={onEnter}
          disabled={busy}
          trailing={(
            <button type="button" className="field-btn" onClick={() => setShow(s => ({ ...s, pw:!s.pw }))} aria-label="Toggle password">
              {show.pw ? <EyeOff size={16}/> : <Eye size={16}/>}
            </button>
          )}
        />
        <label style={LABEL} htmlFor="set-password-confirm-input">Confirm Password</label>
        <TextField
          id="set-password-confirm-input"
          testid="set-password-confirm"
          type={show.confirm ? 'text' : 'password'}
          autoComplete="new-password"
          value={confirm}
          onChange={e => { setConfirm(e.target.value); setErr(null); }}
          onKeyDown={onEnter}
          disabled={busy}
          trailing={(
            <button type="button" className="field-btn" onClick={() => setShow(s => ({ ...s, confirm:!s.confirm }))} aria-label="Toggle confirm">
              {show.confirm ? <EyeOff size={16}/> : <Eye size={16}/>}
            </button>
          )}
        />
        {err && <p data-testid="set-password-error" style={{ color:'var(--accent)', fontSize:13, margin:'12px 0 0' }}>{err}</p>}
        <div style={{ marginTop:20 }}><PrimaryBtn testid="set-password-submit" disabled={busy} onClick={submit}>Update Password</PrimaryBtn></div>
        <div style={{ textAlign:'center', marginTop:16 }}>
          <button type="button" style={{ background:'none', border:'none', color:'var(--muted-ink)' }} onClick={() => onDone?.()}>Cancel and log in</button>
        </div>
      </section>
    </main>
  );
}

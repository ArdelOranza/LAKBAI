import { useEffect, useMemo, useRef, useState } from 'react';
import {
  X, ArrowUp, CornerUpLeft, CornerUpRight, RotateCcw, RotateCw, Merge, Flag,
  LocateFixed, Map as MapIcon, Volume2, VolumeX,
} from 'lucide-react';
import { Map, MapMarker, MarkerContent, MapRoute } from '@/components/ui/map';
import { mapboxToken } from '../staticMap.js';
import { fetchRoute, routeDistanceLabel, routeDurationLabel } from '../directions.js';
import { routeProgress } from '../nav.js';

/** Turn arrow for a Mapbox maneuver. */
function ManeuverIcon({ step, size = 26 }){
  const key = `${step.maneuver} ${step.modifier || ''}`;
  if (/arrive|destination/i.test(key)) return <Flag size={size}/>;
  if (/uturn/i.test(step.maneuver || '')) return <RotateCcw size={size}/>;
  if (/roundabout|rotary/i.test(step.maneuver || '')) return <RotateCw size={size}/>;
  if (/merge/i.test(step.maneuver || '')) return <Merge size={size}/>;
  if (/left/i.test(key)) return <CornerUpLeft size={size}/>;
  if (/right/i.test(key)) return <CornerUpRight size={size}/>;
  return <ArrowUp size={size}/>;
}

/** Centre and zoom that keep the whole route on screen, before the first fix. */
function frameRoute(coordinates){
  const lngs = coordinates.map(c => c[0]);
  const lats = coordinates.map(c => c[1]);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const span = Math.max(maxLng - minLng, maxLat - minLat);
  const zoom = span > 0 ? Math.max(6.5, Math.min(15, Math.log2(180 / span))) : 13;
  return { center: [(minLng + maxLng) / 2, (minLat + maxLat) / 2], zoom };
}

const NAV_ZOOM = 16;
const PLACE_ZOOM = 13;
const OFF_ROUTE_M = 50;
const REROUTE_MIN_MS = 12000;
const REROUTE_DEBOUNCE_MS = 1500;

function arriveClock(seconds){
  if (!(seconds > 0)) return '';
  try {
    return new Date(Date.now() + seconds * 1000)
      .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

/**
 * In-app driving guidance. The Mapbox route is drawn on the app's own map and
 * the camera stays on the live fix while following: a floating card names the
 * next maneuver, the sheet counts down time and distance, and the trip ends on
 * "You have arrived".
 */
export default function RouteSheet({ place, coords, hasFix = true, requestFix, onClose }){
  const [route, setRoute] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [following, setFollowing] = useState(true);
  const [overview, setOverview] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const aliveRef = useRef(true);
  const lastRerouteRef = useRef(0);
  const lastSpokenRef = useRef('');

  const name = place?.name || 'This place';
  const dest = place && place.lng !== null && place.lng !== undefined && place.lng !== '' && place.lat !== null && place.lat !== undefined && place.lat !== '' && Number.isFinite(Number(place.lng)) && Number.isFinite(Number(place.lat))
    ? { lng: Number(place.lng), lat: Number(place.lat) }
    : null;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      try { window.speechSynthesis?.cancel?.(); } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => {
    if (!hasFix || !dest) return undefined;
    const ctrl = new AbortController();
    setRoute(null);
    setError(null);
    setRerouting(false);
    fetchRoute({ from: coords, to: dest, token: mapboxToken(), signal: ctrl.signal })
      .then(r => { if (aliveRef.current && !ctrl.signal.aborted) setRoute(r); })
      .catch(e => {
        if (ctrl.signal.aborted || e?.name === 'AbortError') return;
        if (aliveRef.current) setError(String(e?.message || e));
      });
    return () => ctrl.abort();
  }, [dest?.lng, dest?.lat, hasFix, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const nav = useMemo(
    () => (route ? routeProgress({ ...route, here: coords }) : null),
    [route, coords?.lng, coords?.lat], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const overviewCam = useMemo(
    () => (route?.coordinates?.length ? frameRoute(route.coordinates) : null),
    [route],
  );
  const preview = useMemo(() => (route && !nav ? overviewCam : null), [route, nav, overviewCam]);

  const reroutingRef = useRef(false);
  const rerouteCtrlRef = useRef(null);
  const latestCoordsRef = useRef(coords);
  latestCoordsRef.current = coords;

  useEffect(() => () => {
    rerouteCtrlRef.current?.abort();
  }, [dest?.lng, dest?.lat]);

  // Debounced auto-reroute when the traveler drifts beyond accuracy-adjusted
  // off-route threshold, rate-limited to at most once every 12 seconds.
  const offRouteThreshold = Math.max(OFF_ROUTE_M, (Number(coords?.accuracy) || 0) * 1.5);
  const isOffRoute = Boolean(hasFix && dest && nav && !nav.arrived && nav.offM > offRouteThreshold);
  useEffect(() => {
    if (!isOffRoute || reroutingRef.current) return undefined;
    const wait = Math.max(REROUTE_DEBOUNCE_MS, REROUTE_MIN_MS - (Date.now() - lastRerouteRef.current));
    const timer = setTimeout(() => {
      if (!aliveRef.current || reroutingRef.current) return;
      const from = latestCoordsRef.current;
      if (!from || !dest) return;
      reroutingRef.current = true;
      lastRerouteRef.current = Date.now();
      setRerouting(true);
      rerouteCtrlRef.current?.abort();
      const ctrl = new AbortController();
      rerouteCtrlRef.current = ctrl;
      fetchRoute({ from, to: dest, token: mapboxToken(), signal: ctrl.signal })
        .then(r => {
          if (aliveRef.current && !ctrl.signal.aborted) {
            setRoute(r);
            setError(null);
          }
        })
        .catch(() => { /* keep active route on transient reroute error */ })
        .finally(() => {
          reroutingRef.current = false;
          if (rerouteCtrlRef.current === ctrl) rerouteCtrlRef.current = null;
          if (aliveRef.current) setRerouting(false);
        });
    }, wait);
    return () => clearTimeout(timer);
  }, [isOffRoute, dest?.lng, dest?.lat]); // eslint-disable-line react-hooks/exhaustive-deps

  // Optional spoken turn cues via Web Speech API.
  useEffect(() => {
    if (!voiceOn) {
      lastSpokenRef.current = '';
      try { window.speechSynthesis?.cancel?.(); } catch { /* ignore */ }
      return;
    }
    if (!nav) return;
    if (typeof window === 'undefined' || !window.speechSynthesis || typeof window.SpeechSynthesisUtterance !== 'function') return;
    const key = nav.arrived ? 'arrived' : `${nav.nextStepIndex}:${nav.nextInstruction || ''}`;
    if (!key || key === lastSpokenRef.current) return;
    const text = nav.arrived
      ? `You have arrived at ${name}.`
      : (nav.nextInstruction ? `In ${routeDistanceLabel(nav.toStepM)}, ${nav.nextInstruction}` : '');
    if (!text) return;
    lastSpokenRef.current = key;
    try {
      window.speechSynthesis.cancel();
      const utter = new window.SpeechSynthesisUtterance(text);
      utter.lang = 'en-US';
      window.speechSynthesis.speak(utter);
    } catch { /* speech synthesis unavailable */ }
  }, [voiceOn, nav?.arrived, nav?.nextStepIndex, nav?.nextInstruction, nav?.toStepM, name]);

  // The camera follows the live fix unless the traveler panned away or toggled
  // the route overview. Before a route exists the place itself is on screen.
  const baseCamera = nav
    ? { center: [coords.lng, coords.lat], zoom: NAV_ZOOM }
    : preview
      || (dest ? { center: [dest.lng, dest.lat], zoom: PLACE_ZOOM } : null)
      || (coords ? { center: [coords.lng, coords.lat], zoom: PLACE_ZOOM } : null);
  const activeViewport = overview && overviewCam
    ? overviewCam
    : following
      ? baseCamera
      : undefined;

  const steps = route ? (nav ? route.steps.slice(nav.stepIndex) : route.steps) : [];
  // Mapbox snaps the destination to the nearest road, so the pin belongs on the
  // route's last point — otherwise it drifts off-screen from where the drive ends.
  const endPoint = route?.coordinates?.length
    ? { lng: route.coordinates[route.coordinates.length - 1][0], lat: route.coordinates[route.coordinates.length - 1][1] }
    : dest;
  const arrive = nav && !nav.arrived ? arriveClock(nav.remainingS) : '';
  const loading = hasFix && dest && !route && !error;

  const headTitle = nav
    ? (nav.arrived ? 'Arrived' : routeDurationLabel(nav.remainingS))
    : hasFix ? 'Directions' : 'Location is off';
  const headSub = nav
    ? (nav.arrived ? name : `${routeDistanceLabel(nav.remainingM)}${arrive ? ` · ${arrive} arrival` : ''}`)
    : `to ${name}`;

  return (
    <section className="route-sheet" role="dialog" aria-modal="true" aria-label={`Directions to ${name}`}>
      <div className="nav-map">
        {baseCamera && (
          <Map
            theme="light"
            viewport={activeViewport}
            onViewportChange={() => {}}
            onUserPan={() => { setFollowing(false); setOverview(false); }}
            className="absolute inset-0"
            attributionControl={{ compact: true }}
          >
            {route && (
              <>
                <MapRoute
                  id="lakbai-route-casing"
                  coordinates={route.coordinates}
                  color="#FFFFFF"
                  width={10}
                  opacity={0.92}
                />
                <MapRoute
                  id="lakbai-directions"
                  coordinates={route.coordinates}
                  color="#0066FF"
                  width={6}
                  opacity={0.95}
                />
              </>
            )}
            {hasFix && coords && (
              <MapMarker longitude={coords.lng} latitude={coords.lat}>
                <MarkerContent>
                  <span className="route-start" aria-label="Your location"/>
                </MarkerContent>
              </MapMarker>
            )}
            {endPoint && (
              <MapMarker longitude={endPoint.lng} latitude={endPoint.lat} anchor="bottom" offset={[0, 2]}>
                <MarkerContent>
                  <svg className="route-end" viewBox="0 0 24 33" width="25" height="34" role="img" aria-label={name}>
                    <path
                      d="M12 1.4C6.1 1.4 1.4 6.1 1.4 12c0 8 10.6 19.6 10.6 19.6S22.6 20 22.6 12C22.6 6.1 17.9 1.4 12 1.4Z"
                      fill="#0066FF"
                      stroke="#fff"
                      strokeWidth="2.2"
                      strokeLinejoin="round"
                    />
                    <circle cx="12" cy="12" r="4.1" fill="#fff"/>
                  </svg>
                </MarkerContent>
              </MapMarker>
            )}
          </Map>
        )}

        {nav && (
          <div className="nav-top">
            {nav.arrived ? (
              <div className="nav-card is-done" data-testid="nav-arrived">
                <span className="nav-card-ico"><Flag size={34}/></span>
                <div className="nav-card-text">
                  <span className="nav-card-hint">You have arrived</span>
                  <b>{name}</b>
                </div>
              </div>
            ) : (
              <div className="nav-card" data-testid="nav-turn" aria-live="polite">
                <span className="nav-card-ico">
                  <ManeuverIcon
                    step={{ maneuver: nav.nextManeuver, modifier: nav.nextModifier }}
                    size={34}
                  />
                </span>
                <div className="nav-card-text">
                  <span className="nav-card-hint" data-testid={rerouting ? 'nav-rerouting' : undefined}>
                    {rerouting ? 'Rerouting...' : `in ${routeDistanceLabel(nav.toStepM)}`}
                  </span>
                  <b>{nav.nextInstruction}</b>
                </div>
              </div>
            )}
          </div>
        )}

        {!following && hasFix && nav && (
          <button
            type="button"
            data-testid="nav-recenter"
            aria-label="Recenter on my location"
            onClick={() => { setOverview(false); setFollowing(true); }}
            style={{
              position:'absolute', left:12, bottom:12, zIndex:3,
              display:'inline-flex', alignItems:'center', gap:6,
              background:'#fff', color:'var(--primary)',
              border:'1px solid #EDF1F7', borderRadius:999,
              padding:'8px 14px', fontSize:13, fontWeight:600,
              boxShadow:'0 8px 20px -10px rgba(15,23,42,.45)',
            }}
          >
            <LocateFixed size={16}/> Recenter
          </button>
        )}

        {route && (
          <div style={{ position:'absolute', right:12, bottom:12, zIndex:3, display:'flex', flexDirection:'column', gap:8 }}>
            <button
              type="button"
              data-testid="nav-overview"
              aria-label={overview ? 'Return to turn-by-turn' : 'Route overview'}
              aria-pressed={overview}
              onClick={() => {
                if (overview) { setOverview(false); setFollowing(true); }
                else { setOverview(true); setFollowing(false); }
              }}
              style={{
                width:42, height:42, borderRadius:'50%',
                border:'1px solid #EDF1F7',
                background: overview ? 'var(--primary)' : '#fff',
                color: overview ? '#fff' : 'var(--ink)',
                display:'grid', placeItems:'center', padding:0,
                boxShadow:'0 8px 20px -10px rgba(15,23,42,.45)',
              }}
            >
              <MapIcon size={18}/>
            </button>
            <button
              type="button"
              data-testid="nav-voice"
              aria-label={voiceOn ? 'Mute voice guidance' : 'Unmute voice guidance'}
              aria-pressed={voiceOn}
              onClick={() => setVoiceOn(v => !v)}
              style={{
                width:42, height:42, borderRadius:'50%',
                border:'1px solid #EDF1F7',
                background: voiceOn ? 'var(--primary)' : '#fff',
                color: voiceOn ? '#fff' : 'var(--ink)',
                display:'grid', placeItems:'center', padding:0,
                boxShadow:'0 8px 20px -10px rgba(15,23,42,.45)',
              }}
            >
              {voiceOn ? <Volume2 size={18}/> : <VolumeX size={18}/>}
            </button>
          </div>
        )}
      </div>

      <div className="nav-sheet">
        {loading && <span className="nav-progress" aria-hidden="true"/>}

        <header className="nav-sheet-head">
          <div className="nav-eta" data-testid="route-summary">
            <b>{headTitle}</b>
            <span>{headSub}</span>
          </div>
          <button
            type="button"
            className="nav-close"
            data-testid="route-close"
            aria-label="Close directions"
            onClick={onClose}
          >
            <X size={18}/>
          </button>
        </header>

        {!hasFix && (
          <div data-testid="route-needs-fix">
            <p className="nav-copy">
              Turn on location to get directions from where you are — we won't guess a starting
              point from the middle of Pangasinan.
            </p>
            <button
              type="button"
              className="nav-link"
              data-testid="route-request-fix"
              onClick={() => requestFix?.()}
            >
              Use my location
            </button>
          </div>
        )}

        {hasFix && !dest && (
          <p className="nav-copy" data-testid="route-error">This place has no map coordinates yet.</p>
        )}

        {hasFix && dest && error && (
          <div data-testid="route-error">
            <p className="nav-copy">{error}</p>
            <button type="button" className="nav-link" data-testid="route-retry" onClick={() => setAttempt(n => n + 1)}>
              Try again
            </button>
          </div>
        )}

        {loading && <p className="nav-copy" data-testid="route-loading">Finding the best route…</p>}

        {steps.length > 0 && !nav?.arrived && (
          <div className="nav-sheet-body">
            <ol className="route-steps">
              {steps.map((step, i) => (
                <li
                  key={nav ? nav.stepIndex + i : i}
                  className={'route-step' + (nav && (nav.stepIndex + i) === nav.nextStepIndex ? ' is-next' : '')}
                  data-testid="route-step"
                >
                  <span className="route-turn"><ManeuverIcon step={step} size={19}/></span>
                  <span className="route-step-text">{step.instruction}</span>
                  <span className="route-step-km">{routeDistanceLabel(step.distanceM)}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}

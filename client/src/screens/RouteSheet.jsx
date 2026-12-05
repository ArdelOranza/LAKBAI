import { useEffect, useMemo, useRef, useState } from 'react';
import {
  X, ArrowUp, CornerUpLeft, CornerUpRight, RotateCcw, RotateCw, Merge, Flag,
  Navigation, Route as RouteIcon, Volume2, VolumeX, List, ChevronDown, Check, RefreshCw,
} from 'lucide-react';
import { Map, MapMarker, MarkerContent, MapRoute } from '@/components/ui/map';
import { mapboxToken } from '../staticMap.js';
import { fetchRoute, routeDistanceLabel, routeDurationLabel } from '../directions.js';
import { routeProgress } from '../nav.js';

/** Turn arrow for a Mapbox maneuver. */
function ManeuverIcon({ step, size = 26 }){
  const key = `${step?.maneuver || ''} ${step?.modifier || ''}`;
  if (/arrive|destination/i.test(key)) return <Flag size={size}/>;
  if (/uturn/i.test(step?.maneuver || '')) return <RotateCcw size={size}/>;
  if (/roundabout|rotary/i.test(step?.maneuver || '')) return <RotateCw size={size}/>;
  if (/merge/i.test(step?.maneuver || '')) return <Merge size={size}/>;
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

/** Compass bearing (deg clockwise from north) along the nearest route segment. */
function routeHeading(coordinates, here){
  if (!Array.isArray(coordinates) || coordinates.length < 2 || !here) return 0;
  let bestIdx = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < coordinates.length - 1; i++){
    const dx = coordinates[i][0] - here.lng;
    const dy = coordinates[i][1] - here.lat;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2){ bestD2 = d2; bestIdx = i; }
  }
  const a = coordinates[bestIdx];
  const b = coordinates[Math.min(bestIdx + 1, coordinates.length - 1)];
  const dlng = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180));
  const dlat = b[1] - a[1];
  if (dlng === 0 && dlat === 0) return 0;
  return (Math.atan2(dlng, dlat) * 180) / Math.PI;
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
 * the camera stays on the live fix while following: a high-contrast top banner
 * names the next maneuver (with a docked "Then" preview), floating circular
 * controls toggle voice and overview, and a floating bottom island shows ETA
 * and expandable turn steps.
 */
export default function RouteSheet({ place, coords, hasFix = true, requestFix, onClose }){
  const [route, setRoute] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [following, setFollowing] = useState(true);
  const [overview, setOverview] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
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
  const heading = useMemo(
    () => (route?.coordinates?.length && coords ? routeHeading(route.coordinates, coords) : 0),
    [route, coords?.lng, coords?.lat], // eslint-disable-line react-hooks/exhaustive-deps
  );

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
  const thenStep = nav && !nav.arrived && !rerouting && route?.steps?.[nav.nextStepIndex + 1]
    ? route.steps[nav.nextStepIndex + 1]
    : null;
  const endPoint = route?.coordinates?.length
    ? { lng: route.coordinates[route.coordinates.length - 1][0], lat: route.coordinates[route.coordinates.length - 1][1] }
    : dest;
  const arrive = nav && !nav.arrived ? arriveClock(nav.remainingS) : '';
  const loading = hasFix && dest && !route && !error;
  const pct = nav?.arrived
    ? 100
    : (route?.distanceM > 0 && nav ? Math.min(100, Math.max(4, Math.round((nav.progressM / route.distanceM) * 100))) : 0);

  const headTitle = nav
    ? (nav.arrived ? 'Arrived' : routeDurationLabel(nav.remainingS))
    : hasFix ? 'Directions' : 'Location is off';
  const headSub = nav
    ? (nav.arrived ? name : `${routeDistanceLabel(nav.remainingM)}${arrive ? ` · ${arrive}` : ''}`)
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
                  color="#0F53B8"
                  width={10}
                  opacity={0.88}
                />
                <MapRoute
                  id="lakbai-directions"
                  coordinates={route.coordinates}
                  color="#1A73E8"
                  width={6}
                  opacity={1}
                />
              </>
            )}
            {hasFix && coords && (
              <MapMarker longitude={coords.lng} latitude={coords.lat}>
                <MarkerContent>
                  <span className="route-puck-wrap" aria-label="Your location">
                    <span className="route-puck-cone" style={{ transform: `rotate(${heading}deg)` }}/>
                    <span className="route-puck">
                      <svg viewBox="0 0 24 24" width="16" height="16" style={{ transform: `rotate(${heading}deg)` }} aria-hidden="true">
                        <path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z" fill="#1A73E8"/>
                      </svg>
                    </span>
                  </span>
                </MarkerContent>
              </MapMarker>
            )}
            {endPoint && (
              <MapMarker longitude={endPoint.lng} latitude={endPoint.lat} anchor="bottom" offset={[0, 2]}>
                <MarkerContent>
                  <svg className="route-end" viewBox="0 0 28 38" width="26" height="36" role="img" aria-label={name}>
                    <path
                      d="M14 1.5C7.1 1.5 1.5 7.1 1.5 14c0 9.4 12.5 22.5 12.5 22.5S26.5 23.4 26.5 14C26.5 7.1 20.9 1.5 14 1.5Z"
                      fill="#EA4335"
                      stroke="#fff"
                      strokeWidth="2.2"
                      strokeLinejoin="round"
                    />
                    <circle cx="14" cy="14" r="4.6" fill="#960A0A"/>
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
                <div className="nav-card-main">
                  <span className="nav-card-ico"><Check size={28}/></span>
                  <div className="nav-card-text">
                    <span className="nav-card-dist">You have arrived</span>
                    <b>{name}</b>
                  </div>
                </div>
              </div>
            ) : (
              <div className={'nav-card' + (rerouting ? ' is-rerouting' : '')} data-testid="nav-turn" aria-live="polite">
                <div className="nav-card-main">
                  <span className="nav-card-ico">
                    {rerouting ? (
                      <RefreshCw size={24} className="spin"/>
                    ) : (
                      <ManeuverIcon
                        step={{ maneuver: nav.nextManeuver, modifier: nav.nextModifier }}
                        size={28}
                      />
                    )}
                  </span>
                  <div className="nav-card-text">
                    <span className="nav-card-dist" data-testid={rerouting ? 'nav-rerouting' : undefined}>
                      {rerouting ? 'Rerouting...' : `in ${routeDistanceLabel(nav.toStepM)}`}
                    </span>
                    <b>{nav.nextInstruction}</b>
                  </div>
                </div>
                {thenStep && (
                  <div className="nav-then-strip">
                    <span className="nav-then-tag">Then</span>
                    <ManeuverIcon step={thenStep} size={13}/>
                    <span className="nav-then-txt">{thenStep.instruction}</span>
                  </div>
                )}
                {rerouting && <span className="nav-reroute-bar" aria-hidden="true"/>}
              </div>
            )}
          </div>
        )}

        {!following && hasFix && nav && (
          <button
            type="button"
            className="nav-recenter"
            data-testid="nav-recenter"
            aria-label="Recenter on my location"
            onClick={() => { setOverview(false); setFollowing(true); }}
          >
            <Navigation size={14}/> Re-center
          </button>
        )}

        {route && (
          <div className="nav-rail">
            <button
              type="button"
              className={'nav-fab' + (voiceOn ? ' is-on' : '')}
              data-testid="nav-voice"
              aria-label={voiceOn ? 'Mute voice guidance' : 'Unmute voice guidance'}
              aria-pressed={voiceOn}
              onClick={() => setVoiceOn(v => !v)}
            >
              {voiceOn ? <Volume2 size={19}/> : <VolumeX size={19}/>}
            </button>
            <button
              type="button"
              className={'nav-fab' + (overview ? ' is-on' : '')}
              data-testid="nav-overview"
              aria-label={overview ? 'Return to turn-by-turn' : 'Route overview'}
              aria-pressed={overview}
              onClick={() => {
                if (overview) { setOverview(false); setFollowing(true); }
                else { setOverview(true); setFollowing(false); setStepsOpen(false); }
              }}
            >
              <RouteIcon size={19}/>
            </button>
          </div>
        )}

        <div className="nav-sheet">
          {loading && <span className="nav-progress" aria-hidden="true"/>}

          {steps.length > 0 && !nav?.arrived && (
            <button
              type="button"
              className="nav-handle"
              aria-label={stepsOpen ? 'Hide turn steps' : 'Show turn steps'}
              onClick={() => setStepsOpen(o => !o)}
            >
              <span/>
            </button>
          )}

          <header className="nav-sheet-head">
            <button
              type="button"
              className="nav-circle-btn is-close"
              data-testid="route-close"
              aria-label="Close directions"
              onClick={onClose}
            >
              <X size={19}/>
            </button>

            <div className="nav-eta" data-testid="route-summary">
              <b className={nav ? 'is-live' : ''}>{headTitle}</b>
              <span>{headSub}</span>
            </div>

            {steps.length > 0 && !nav?.arrived ? (
              <button
                type="button"
                className={'nav-circle-btn' + (stepsOpen ? ' is-on' : '')}
                data-testid="nav-steps-toggle"
                aria-label={stepsOpen ? 'Collapse directions list' : 'Expand directions list'}
                aria-expanded={stepsOpen}
                onClick={() => setStepsOpen(o => !o)}
              >
                {stepsOpen ? <ChevronDown size={19}/> : <List size={19}/>}
              </button>
            ) : (
              <span style={{ width: 44 }} aria-hidden="true"/>
            )}
          </header>

          {nav && (
            <div className="nav-trip-bar" aria-hidden="true">
              <div className={'nav-trip-fill' + (nav.arrived ? ' is-done' : '')} style={{ width: `${pct}%` }}/>
            </div>
          )}

          {!hasFix && (
            <div data-testid="route-needs-fix" className="nav-state-box">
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
            <div data-testid="route-error" className="nav-state-box">
              <p className="nav-copy">{error}</p>
              <button type="button" className="nav-link" data-testid="route-retry" onClick={() => setAttempt(n => n + 1)}>
                Try again
              </button>
            </div>
          )}

          {loading && <p className="nav-copy" data-testid="route-loading">Finding the best route…</p>}

          {steps.length > 0 && !nav?.arrived && (
            <div className={'nav-sheet-body' + (stepsOpen ? ' is-open' : '')}>
              <div className="nav-drawer-dest">{name}</div>
              <ol className="route-steps">
                {steps.map((step, i) => (
                  <li
                    key={nav ? nav.stepIndex + i : i}
                    className={'route-step' + (nav && (nav.stepIndex + i) === nav.nextStepIndex ? ' is-next' : '')}
                    data-testid="route-step"
                  >
                    <span className="route-turn"><ManeuverIcon step={step} size={15}/></span>
                    <span className="route-step-text">{step.instruction}</span>
                    <span className="route-step-km">{routeDistanceLabel(step.distanceM)}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {nav?.arrived && (
            <div className="nav-arrived-foot">
              <button type="button" className="primary-btn" onClick={onClose}>Done</button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

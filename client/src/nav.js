import { haversineKm } from './geo.js';

/**
 * Live-guidance math for the in-app route.
 *
 * The Mapbox route already carries everything a driver needs: the polyline and
 * one distance per maneuver. Projecting the live GPS fix onto that line gives
 * Google-Maps-like numbers (remaining time, next turn, how far to it) without a
 * second API call per tick.
 */

const ARRIVED_M = 35;

function validCoord(v){
  return v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v));
}

function metres(a, b){
  const km = haversineKm(a[0], a[1], b[0], b[1]);
  return km == null ? 0 : km * 1000;
}

/** Closest point on segment A→B to P, in local metres (equirectangular). */
function projectOnSegment(p, a, b){
  const latRef = ((a[1] + b[1] + p[1]) / 3) * (Math.PI / 180);
  const mx = 111320 * Math.cos(latRef);
  const my = 110540;
  const ax = (a[0] - p[0]) * mx, ay = (a[1] - p[1]) * my;
  const bx = (b[0] - p[0]) * mx, by = (b[1] - p[1]) * my;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
  const cx = ax + dx * t, cy = ay + dy * t;
  return { t, offM: Math.hypot(cx, cy) };
}

/** Shortest distance from the fix to the polyline, plus where along it we are. */
function locate(coordinates, here){
  let best = { offM: Infinity, atM: 0, segIdx: 0, segT: 0 };
  let travelled = 0;
  for (let i = 0; i < coordinates.length - 1; i++){
    const a = coordinates[i], b = coordinates[i + 1];
    const segM = metres(a, b);
    const { t, offM } = projectOnSegment([here.lng, here.lat], a, b);
    if (offM < best.offM) best = { offM, atM: travelled + segM * t, segIdx: i, segT: t };
    travelled += segM;
  }
  return { ...best, totalM: travelled };
}

/**
 * Trim the passed portion of the route behind `here` so only the path ahead
 * stays drawn on screen. Starts at the projected point on the nearest segment.
 */
export function remainingRoute(coordinates, here){
  if (!Array.isArray(coordinates) || coordinates.length < 2) return Array.isArray(coordinates) ? coordinates : [];
  if (!here || !validCoord(here.lng) || !validCoord(here.lat)) return coordinates;

  const { segIdx, segT } = locate(coordinates, { lng: Number(here.lng), lat: Number(here.lat) });
  if (segIdx === 0 && segT <= 1e-9) return coordinates;

  const a = coordinates[segIdx];
  const b = coordinates[segIdx + 1];
  const proj = [
    a[0] + (b[0] - a[0]) * segT,
    a[1] + (b[1] - a[1]) * segT,
  ];
  const tail = coordinates.slice(segIdx + 1);
  if (segT >= 1 - 1e-9 && tail.length >= 2) return tail;
  return [proj, ...tail];
}

const CORNER_ZONE_M = 25;

function segBearing(a, b){
  const dlng = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180));
  const dlat = b[1] - a[1];
  if (dlng === 0 && dlat === 0) return 0;
  return ((Math.atan2(dlng, dlat) * 180) / Math.PI + 360) % 360;
}

function shortestDeg(from, to){
  return (((to - from) % 360) + 540) % 360 - 180;
}

/**
 * Heading-up compass bearing (deg clockwise from north) at `here` along the
 * route, smoothly blended across corners so the map rotates naturally.
 */
export function routeBearing(coordinates, here){
  if (!Array.isArray(coordinates) || coordinates.length < 2) return 0;
  if (!here || !validCoord(here.lng) || !validCoord(here.lat)) return segBearing(coordinates[0], coordinates[1]);

  const { segIdx, segT } = locate(coordinates, { lng: Number(here.lng), lat: Number(here.lat) });
  const a = coordinates[segIdx];
  const b = coordinates[segIdx + 1];
  const len = metres(a, b);
  let angle = segBearing(a, b);

  if (len > 0){
    const intoM = len * segT;
    const remM = len * (1 - segT);
    if (segIdx < coordinates.length - 2 && remM < CORNER_ZONE_M){
      const blend = 1 - remM / CORNER_ZONE_M;
      const ease = blend * blend * (3 - 2 * blend) * 0.5;
      angle += shortestDeg(angle, segBearing(b, coordinates[segIdx + 2])) * ease;
    } else if (segIdx > 0 && intoM < CORNER_ZONE_M){
      const prevAngle = segBearing(coordinates[segIdx - 1], a);
      const blend = intoM / CORNER_ZONE_M;
      const ease = 0.5 + blend * blend * (3 - 2 * blend) * 0.5;
      angle = prevAngle + shortestDeg(prevAngle, angle) * ease;
    }
  }

  return ((angle % 360) + 360) % 360;
}

/**
 * Where the traveler is on the route right now.
 * Returns null when the route line is unusable, so callers show the route
 * without live numbers instead of inventing them.
 */
export function routeProgress({ coordinates, steps = [], here, durationS = 0, distanceM = 0 } = {}){
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  if (!here || !validCoord(here.lng) || !validCoord(here.lat)) return null;

  const herePt = { lng: Number(here.lng), lat: Number(here.lat) };
  const { offM, atM, totalM } = locate(coordinates, herePt);
  const scale = Number(distanceM) > 0 && totalM > 0 ? Number(distanceM) / totalM : 1;
  const progressM = Math.min(atM * scale, Math.max(Number(distanceM) || totalM, 0));
  const endM = Number(distanceM) || totalM;
  const remainingM = Math.max(0, endM - progressM);

  // Step distances sum to the leg total; walk them to find the current leg and
  // the upcoming maneuver at its end.
  let cursor = 0;
  let stepIndex = steps.length ? steps.length - 1 : -1;
  let stepEndM = endM;
  for (let i = 0; i < steps.length; i++){
    const d = Number(steps[i].distanceM) || 0;
    cursor += d;
    if (cursor > progressM){ stepIndex = i; stepEndM = cursor; break; }
  }
  const currentStep = stepIndex >= 0 ? steps[stepIndex] : null;
  const nextStepIndex = stepIndex >= 0 ? Math.min(stepIndex + 1, steps.length - 1) : -1;
  const next = nextStepIndex >= 0 ? steps[nextStepIndex] : null;

  // Mapbox gives a duration per maneuver. Counting those down is the accurate
  // ETA (a jammed leg is slower than its distance suggests); the route-level
  // duration is only the fallback for fixtures without per-step times.
  let remainingS = 0;
  const timed = steps.some(s => Number(s.durationS) > 0);
  if (timed && currentStep){
    const curDist = Number(currentStep.distanceM) || 0;
    const left = Math.max(0, Math.min(1, curDist > 0 ? (stepEndM - progressM) / curDist : 0));
    remainingS = (Number(currentStep.durationS) || 0) * left;
    for (let i = stepIndex + 1; i < steps.length; i++) remainingS += Number(steps[i].durationS) || 0;
  } else {
    remainingS = endM > 0 ? Math.max(0, (Number(durationS) || 0) * (remainingM / endM)) : 0;
  }
  remainingS = Math.max(0, remainingS);

  return {
    progressM,
    remainingM,
    remainingS,
    offM,
    stepIndex,
    nextStepIndex,
    toStepM: Math.max(0, stepEndM - progressM),
    nextInstruction: next ? next.instruction : null,
    nextManeuver: next ? next.maneuver : null,
    nextModifier: next ? next.modifier : null,
    arrived: remainingM <= ARRIVED_M && offM <= ARRIVED_M,
  };
}

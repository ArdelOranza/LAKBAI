import { useEffect, useRef, useState } from 'react';
import { pullResistance, shouldRefresh, REFRESH_PX, MAX_PULL_PX } from './pullToRefresh.js';

const RING_R = 8;
const RING_C = 2 * Math.PI * RING_R;

/** Nearest scrollable ancestor of `node` (bounded by `root`), or null. */
function scrollableFrom(node, root){
  let el = node;
  while (el && el !== root){
    if (el.scrollHeight > el.clientHeight + 1){
      const oy = typeof getComputedStyle === 'function' ? getComputedStyle(el).overflowY : '';
      if (oy === 'auto' || oy === 'scroll') return el;
    }
    el = el.parentElement;
  }
  return null;
}

/**
 * Pull-to-refresh for a screen: drag down from the top of the content to run
 * `onRefresh`, a short pull snaps back. `enabled={false}` renders the children
 * untouched (the Map screen opts out).
 */
export default function PullToRefresh({ onRefresh, enabled = true, children }){
  const wrapRef = useRef(null);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const scrollRef = useRef(null);
  const startX = useRef(0);
  const startY = useRef(0);
  const rawY = useRef(0);
  const armed = useRef(false);
  const busyRef = useRef(false);
  const refreshIdRef = useRef(0);
  const [pull, setPull] = useState(0);
  const [rawPull, setRawPull] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !enabled) return undefined;
    const onStart = e => {
      if (busyRef.current || e.touches.length !== 1){ armed.current = false; return; }
      startX.current = e.touches[0].clientX;
      startY.current = e.touches[0].clientY;
      rawY.current = 0;
      const scroller = scrollableFrom(e.target, el);
      scrollRef.current = scroller;
      armed.current = !scroller || scroller.scrollTop <= 0;
    };
    const onMove = e => {
      if (!armed.current || busyRef.current) return;
      if (e.touches.length !== 1){
        armed.current = false;
        rawY.current = 0;
        setDragging(false);
        setPull(0);
        setRawPull(0);
        return;
      }
      const dx = e.touches[0].clientX - startX.current;
      const dy = e.touches[0].clientY - startY.current;
      if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)){
        armed.current = false;
        rawY.current = 0;
        setDragging(false);
        setPull(0);
        setRawPull(0);
        return;
      }
      rawY.current = dy;
      const scroller = scrollRef.current;
      if (dy <= 0 || (scroller && scroller.scrollTop > 0)){
        armed.current = false;
        setDragging(false);
        setPull(0);
        setRawPull(0);
        return;
      }
      setDragging(true);
      setRawPull(dy);
      setPull(pullResistance(dy));
      if (e.cancelable && e.preventDefault) e.preventDefault();
    };
    const cancel = () => {
      armed.current = false;
      rawY.current = 0;
      setDragging(false);
      if (!busyRef.current){
        setPull(0);
        setRawPull(0);
      }
    };
    const finish = () => {
      const dy = rawY.current;
      armed.current = false;
      rawY.current = 0;
      setDragging(false);
      if (shouldRefresh(dy) && !busyRef.current){
        const id = ++refreshIdRef.current;
        busyRef.current = true;
        setBusy(true);
        setRawPull(REFRESH_PX);
        setPull(Math.min(MAX_PULL_PX, 58));
        Promise.resolve(refreshRef.current ? refreshRef.current() : undefined).finally(() => {
          if (refreshIdRef.current !== id) return;
          busyRef.current = false;
          setBusy(false);
          setPull(0);
          setRawPull(0);
        });
      } else {
        setPull(0);
        setRawPull(0);
      }
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', finish);
    el.addEventListener('touchcancel', cancel);
    return () => {
      refreshIdRef.current += 1;
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', finish);
      el.removeEventListener('touchcancel', cancel);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled){
      refreshIdRef.current += 1;
      setDragging(false);
      setPull(0);
      setRawPull(0);
      setBusy(false);
      busyRef.current = false;
    }
  }, [enabled]);

  if (!enabled) return children;

  const progress = busy ? 1 : Math.min(1, Math.max(0, rawPull / REFRESH_PX));
  const ready = !busy && shouldRefresh(rawPull);
  const visible = busy || pull > 3;
  const pillY = busy ? 12 : Math.max(-44, Math.min(20, pull - 42));
  const dashOffset = RING_C * (1 - Math.max(0.08, progress * 0.88));
  const label = busy ? 'Refreshing…' : ready ? 'Release to refresh' : 'Pull to refresh';

  return (
    <div
      ref={wrapRef}
      className={'ptr-wrap' + (dragging ? ' is-dragging' : '') + (busy ? ' is-busy' : '')}
      data-testid="ptr-wrap"
      style={{ flex:1, minHeight:0, display:'flex', flexDirection:'column', position:'relative', overflow:'hidden' }}
    >
      <div
        className={'ptr-bar' + (busy ? ' busy' : '') + (ready ? ' ready' : '') + (visible ? ' visible' : '')}
        style={{
          transform: `translate3d(0, ${pillY}px, 0) scale(${visible ? (ready ? 1.03 : 1) : 0.9})`,
          opacity: visible ? Math.min(1, busy ? 1 : progress * 1.35) : 0,
        }}
        role={busy ? 'status' : undefined}
        aria-label={busy ? 'Refreshing' : undefined}
        aria-hidden={busy ? undefined : true}
      >
        <div className="ptr-pill">
          <span
            className="ptr-ring"
            style={busy ? undefined : { transform: `rotate(${Math.round(progress * 210)}deg)` }}
          >
            <svg viewBox="0 0 22 22" width="18" height="18" aria-hidden="true">
              <circle className="ptr-ring-track" cx="11" cy="11" r={RING_R} />
              <circle
                className="ptr-ring-fill"
                cx="11"
                cy="11"
                r={RING_R}
                strokeDasharray={RING_C}
                strokeDashoffset={busy ? RING_C * 0.28 : dashOffset}
              />
            </svg>
          </span>
          <span className="ptr-label">{label}</span>
        </div>
      </div>
      <div
        className="ptr-body"
        style={{
          flex:1,
          minHeight:0,
          display:'flex',
          flexDirection:'column',
          transform: pull > 0 ? `translate3d(0, ${pull}px, 0)` : 'none',
        }}
      >
        {children}
      </div>
    </div>
  );
}

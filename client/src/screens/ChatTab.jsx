import { Fragment, useEffect, useRef, useState } from 'react';
import {
  ArrowUp, Mic, Plus, CircleCheck, MapPin, Star, CheckCheck,
  ChevronRight, ChevronDown, EllipsisVertical, SlidersHorizontal, MessageSquarePlus,
  Bookmark, Navigation, ArrowLeft, History, Ticket, Square,
} from 'lucide-react';
import { chat } from '../api.js';
import { fetchSpots } from '../spots.js';
import { cardFor, cardsFromMore, cardPlace } from '../chatCards.js';
import { answerLead } from '../chatAnswer.js';
import { listThreads, saveThread, cleanMessages, cachedThreads } from '../chatStore.js';
import { placeImage, mapboxToken } from '../staticMap.js';
import { MdText } from '../mdText.jsx';
import AiAvatar from '../aiAvatar.jsx';
import { saveFavorite, listFavorites } from '../store.js';
import { haversineKm, formatDistance, driveMinutes, proximityOf } from '../geo.js';
import { suggestionsFor } from '../chatSuggest.js';
import { topicTabs } from '../chatTopics.js';
import { buildChatContext } from '../chatContext.js';
import { MAX_MESSAGE, clampMessage } from '../chatLimits.js';
import { readLocalPrefs } from '../prefs.js';
import { PhotoPlaceholder } from '../ui.jsx';
import AiStatusDot from '../AiStatusDot.jsx';
import { checkAiStatus } from '../aiStatus.js';
import Logo from '../logo.jsx';
import { startVoiceInput } from '../voice.js';
// import AiBackdrop from '../AiBackdrop.jsx'; // parked: the chat background stays plain

// Short on purpose: say what the assistant is for, not everything it can do.
// Fares and terminals are answered when asked; they are not advertised here.
const WELCOME = { id:'welcome', role:'ai', text:"Hi! I'm LakbAI. I'm here to help you travel around Pangasinan — ask me about places, food, fees, or a day trip." };
/**
 * The greeting is UI copy, not conversation history. A thread that opened with
 * the greeting keeps it at the top, but always with the current wording; a
 * thread saved without one is left untouched (no greeting is injected into an
 * old conversation).
 */
function withWelcome(messages){
  const list = Array.isArray(messages) ? messages : [];
  if (!list.length) return [WELCOME];
  return list.map(m => (m && m.id === 'welcome' ? { ...m, text: WELCOME.text } : m));
}
const STARTERS = [
  'Tourist spots in Bayambang',
  'Where should I eat in Dagupan?',
  'Fees at Balungao zipline',
];
const MAP_TOKEN = mapboxToken();
const SWITCHING_USER = Symbol('switching-user');
const LogoIcon = ({ size = 12 }) => <Logo size={size}/>;
const CHIP_ICON = { plan: LogoIcon, more: MapPin, beach: LogoIcon, festival: Ticket, food: MapPin };
let uid = 0;
const nid = () => 'm' + (++uid);
const signatureOf = (messages, id) => `${id || ''}:${messages.length}:${messages[messages.length - 1]?.id || ''}`;
const newThreadId = () => `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
/** Restored ids must not collide with fresh ones after a reload (uid resets). */
function seedUid(messages){
  for (const m of messages || []){
    const n = Number(String(m && m.id || '').replace(/^m/, ''));
    if (Number.isFinite(n) && n > uid) uid = n;
  }
}
const clock = ts => new Date(ts).toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
function dayLabel(ts){
  const d = new Date(ts), now = new Date();
  const day = d.toDateString() === now.toDateString()
    ? 'Today'
    : d.toLocaleDateString([], { month:'short', day:'numeric' });
  return day + ' • ' + clock(ts);
}
function distanceLine(km){
  const mins = driveMinutes(km);
  return `${mins} ${mins === 1 ? 'min' : 'mins'} away • ${formatDistance(km)}`;
}

function ChatHero({ card, coords, hasFix = true, user, showToast, push, saved, onSaved, openDirections }){
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const km = hasFix ? haversineKm(coords.lng, coords.lat, card.lng, card.lat) : null;
  const img = placeImage(card, MAP_TOKEN);
  const place = cardPlace(card);

  async function add(e){
    e.stopPropagation();
    if (saved || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await saveFavorite(user, {
        id: card.id, name: card.name, lng: card.lng, lat: card.lat,
        photo: place.photo, categories: place.categories,
      });
      if (res.error) { showToast('Sign in to save', 'error', res.error); return; }
      onSaved(card);
      showToast('Added to Trip');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  function directions(e){
    e.stopPropagation();
    if (!openDirections) { push({ name:'detail', place }); return; }
    openDirections(place);
  }

  return (
    <article
      className="chat-hero"
      data-testid="chat-card"
      onClick={() => push({ name:'detail', place })}
      role="button"
      tabIndex={0}
      onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); push({ name:'detail', place }); } }}
    >
      <div className="chat-hero-media">
        {img
          ? <img src={img} alt={card.name} loading="lazy" onError={e => { e.currentTarget.style.display = 'none'; }}/>
          : <PhotoPlaceholder size={30}/>}

        {card.hint && (
          <span className="chat-hero-town">
            <MapPin size={10}/> {card.hint}
          </span>
        )}
      </div>

      <div className="chat-hero-body">
        <h3 className="chat-hero-name">{card.name}</h3>

        <div className="chat-hero-meta">
          {card.rating != null && (
            <span className="chat-hero-rating">
              <Star size={11} fill="currentColor" strokeWidth={0}/> {card.rating}
            </span>
          )}
          {card.reviews && <span>{card.reviews} reviews</span>}
          {km != null && (
            <button type="button" className="chat-hero-dist" onClick={directions} aria-label={'Drive to ' + card.name}>
              <Navigation size={11}/> {distanceLine(km)}
            </button>
          )}
        </div>

        {card.description && <p className="chat-hero-desc">{card.description}</p>}
        {card.fees && <p className="chat-hero-fees"><Ticket size={12}/> <span>{card.fees}</span></p>}

        <button
          type="button"
          data-testid="chat-card-save"
          className="chat-hero-save"
          onClick={add}
          disabled={saved || saving}
        >
          {saved ? <><CircleCheck size={16}/> Added to Trip</> : <><Plus size={16}/> Add to Trip</>}
        </button>
      </div>
    </article>
  );
}

function ChatRow({ card, coords, hasFix = true, user, push, showToast, saved, onSaved }){
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const km = hasFix ? haversineKm(coords.lng, coords.lat, card.lng, card.lat) : null;
  const img = placeImage(card, MAP_TOKEN);
  const place = cardPlace(card);
  const meta = [
    card.hint,
    card.rating != null ? '★ ' + card.rating : '',
    km != null ? distanceLine(km) : '',
  ].filter(Boolean).join(' · ');

  async function add(e){
    e.stopPropagation();
    if (saved || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await saveFavorite(user, {
        id: card.id, name: card.name, lng: card.lng, lat: card.lat,
        photo: place.photo, categories: place.categories,
      });
      if (res.error) { showToast('Sign in to save', 'error', res.error); return; }
      onSaved(card);
      showToast('Added to Trip');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <article
      className="chat-row"
      data-testid="chat-row"
      onClick={() => push({ name:'detail', place })}
      role="button"
      tabIndex={0}
      onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); push({ name:'detail', place }); } }}
    >
      <div className="chat-row-media">
        {img
          ? <img src={img} alt={card.name} loading="lazy" onError={e => { e.currentTarget.style.display = 'none'; }}/>
          : <PhotoPlaceholder size={18}/>}
      </div>
      <div className="chat-row-body">
        <b className="chat-row-name">{card.name}</b>
        {meta && <span className="chat-row-sub">{meta}</span>}
      </div>
      <button
        type="button"
        data-testid="chat-row-save"
        className="chat-row-save"
        onClick={add}
        disabled={saved || saving}
        aria-label={saved ? card.name + ' added to Trip' : 'Add ' + card.name + ' to Trip'}
      >
        {saved ? <CircleCheck size={15}/> : <Plus size={16}/>}
      </button>
    </article>
  );
}

export default function ChatTab({ user, coords, hasFix = true, push, setTab, showToast, openDirections, ask, onAskUsed }){
  // Paint the saved conversation from the local mirror on the first frame.
  // Supabase is a background sync, never a gate: waiting on it made the thread
  // disappear into the welcome card on every tab switch / reload.
  const [initial] = useState(() => {
    const threads = cachedThreads(user);
    const latest = threads.find(t => Array.isArray(t.messages) && t.messages.length) || null;
    if (latest) seedUid(latest.messages);
    return {
      threads,
      latest,
      thread: latest
        ? { id: latest.id, created_at: latest.created_at, updated_at: latest.updated_at }
        : { id: newThreadId(), created_at: new Date().toISOString() },
    };
  });
  const [msgs, setMsgs] = useState(() => withWelcome(initial.latest?.messages));
  // A draft handed over from a place ("Ask LakbAI") seeds the box at mount.
  const [input, setInput] = useState(() => (ask ? clampMessage(ask) : ''));
  const [busy, setBusy] = useState(false);
  const [spots, setSpots] = useState([]);
  const [savedIds, setSavedIds] = useState(() => new Set());
  const [menu, setMenu] = useState(false);
  const [starters, setStarters] = useState(false);
  const [listening, setListening] = useState(false);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [aiDown, setAiDown] = useState(false);
  const [history, setHistory] = useState(() => initial.threads);
  const [openLists, setOpenLists] = useState(() => new Set());
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const threadRef = useRef(initial.thread);
  const savedSigRef = useRef(initial.latest ? signatureOf(initial.latest.messages, initial.latest.id) : '');
  const msgsRef = useRef(msgs);
  msgsRef.current = msgs;
  const nearBottomRef = useRef(true);
  // Any local edit (send, new chat, open another thread) wins over a cloud row
  // that was already in flight when it happened.
  const dirtyRef = useRef(false);
  // Thread ids change when the first save returns a canonical id. Answers in
  // flight must survive that, so they track a generation instead of the id.
  const genRef = useRef(0);
  const activeUserRef = useRef(user?.id);
  const msgsUserRef = useRef(user?.id);
  const abortRef = useRef(null);
  const recogRef = useRef(null);

  function stop(){ abortRef.current?.abort(new Error('stopped by traveler')); }
  function onLogScroll(){
    const el = listRef.current;
    if (!el) return;
    nearBottomRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) <= 120;
  }

  useEffect(() => {
    const el = listRef.current;
    if (el && nearBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [msgs, busy]);
  useEffect(() => { fetchSpots().then(setSpots).catch(() => {}); }, []);

  // Focus the handed-over draft (seeded as initial input above) and consume it
  // once so returning to Chat later starts empty.
  useEffect(() => {
    if (!ask) return;
    inputRef.current?.focus();
    onAskUsed?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The composer grows with the message so a long question is never hidden
  // behind a one-line box, then scrolls once it hits the cap. It wraps and
  // pins overflow-x shut, so a long line never scrolls sideways. Collapse the
  // box before measuring: a fixed height makes scrollHeight report at least the
  // current height, so without this the box grows once and never shrinks back.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const content = el.scrollHeight || 0;
    el.style.height = Math.min(120, Math.max(38, content)) + 'px';
    el.style.overflowY = content > 120 ? 'auto' : 'hidden';
    el.style.overflowX = 'hidden';
  }, [input]);

  // Abort any in-flight request or speech recognition on unmount.
  useEffect(() => () => {
    abortRef.current?.abort(new Error('unmounted'));
    abortRef.current = null;
    try { recogRef.current?.stop(); } catch { /* ignore */ }
  }, []);

  // Close menus on Escape.
  useEffect(() => {
    if (!menu && !starters) return;
    const onKey = e => {
      if (e.key === 'Escape'){
        setMenu(false);
        setStarters(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu, starters]);

  // Reconcile with the account history in the background. The screen already
  // shows the local mirror, so a slow or failed network never blanks it.
  useEffect(() => {
    let alive = true;
    const userId = user?.id;
    if (activeUserRef.current !== userId){
      // A different account: stop active requests and swap to that account's
      // mirror before reconciling with cloud history.
      activeUserRef.current = userId;
      msgsUserRef.current = SWITCHING_USER;
      stop();
      abortRef.current = null;
      setBusy(false);
      setSavedIds(new Set());
      nearBottomRef.current = true;
      genRef.current += 1;
      const threads = cachedThreads(user);
      const latest = threads.find(t => Array.isArray(t.messages) && t.messages.length) || null;
      dirtyRef.current = false;
      if (latest) seedUid(latest.messages);
      const nextMsgs = withWelcome(latest?.messages);
      msgsRef.current = nextMsgs;
      setHistory(threads);
      setMsgs(nextMsgs);
      threadRef.current = latest
        ? { id: latest.id, created_at: latest.created_at, updated_at: latest.updated_at }
        : { id: newThreadId(), created_at: new Date().toISOString() };
      savedSigRef.current = latest ? signatureOf(latest.messages, latest.id) : '';
    }
    listThreads(user).then(threads => {
      if (!alive) return;
      const list = threads || [];
      setHistory(list);
      const latest = list.find(t => Array.isArray(t.messages) && t.messages.length) || null;
      if (!latest || !Array.isArray(latest.messages) || !latest.messages.length) return;
      if (dirtyRef.current) return;
      const current = msgsRef.current;
      const sameThread = latest.id === threadRef.current?.id;
      const cloudTime = Date.parse(latest.updated_at || '') || 0;
      const localTime = Date.parse(threadRef.current?.updated_at || '') || 0;
      const cloudLastId = latest.messages[latest.messages.length - 1]?.id;
      const localLastId = current[current.length - 1]?.id;
      const cloudIsNewer = !sameThread
        || latest.messages.length > current.length
        || cloudTime > localTime
        || (cloudTime === localTime && Boolean(cloudLastId) && cloudLastId !== localLastId);
      if (!cloudIsNewer) return;
      seedUid(latest.messages);
      threadRef.current = { id: latest.id, created_at: latest.created_at, updated_at: latest.updated_at };
      savedSigRef.current = signatureOf(latest.messages, latest.id);
      setMsgs(withWelcome(latest.messages));
    }).catch(() => { /* the local mirror already holds the chat */ });
    return () => { alive = false; };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Persist after every settled change. Loading placeholders are stripped and
  // the signature guard avoids rewriting the same state twice.
  useEffect(() => {
    if (msgsUserRef.current !== user?.id){
      if (msgs !== msgsRef.current) return;
      msgsUserRef.current = user?.id;
    }
    const messages = cleanMessages(msgs);
    if (!messages.some(m => m.role === 'user')) return;
    const id = threadRef.current?.id;
    const gen = genRef.current;
    const sig = signatureOf(messages, id);
    if (sig === savedSigRef.current) return;
    savedSigRef.current = sig;
    saveThread(user, { ...(threadRef.current || {}), messages }).then(saved => {
      if (!saved || !saved.id) return;
      const previousId = id;
      if (genRef.current === gen && threadRef.current?.id === previousId){
        threadRef.current = { ...(threadRef.current || {}), id: saved.id, created_at: saved.created_at, updated_at: saved.updated_at };
        if (saved.id !== previousId){
          savedSigRef.current = signatureOf(saved.messages || messages, saved.id);
        }
      }
      if (activeUserRef.current !== user?.id) return;
      setHistory(prev => [
        { id: saved.id, title: saved.title, messages: saved.messages, created_at: saved.created_at, updated_at: saved.updated_at },
        ...prev.filter(t => t.id !== saved.id && t.id !== previousId),
      ].slice(0, 12));
    }).catch(() => { /* the local mirror already holds the chat */ });
  }, [msgs, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Seed saved buttons from the already-saved favorites, so a place saved in
  // a previous session doesn't read as unsaved ("Add to Trip" again).
  useEffect(() => {
    let alive = true;
    listFavorites(user).then(r => {
      if (!alive || r.error || !Array.isArray(r.data)) return;
      setSavedIds(new Set(r.data.map(f => f.place_id).filter(Boolean)));
    }).catch(() => {});
    return () => { alive = false; };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let alive = true;
    const up = () => {
      setOnline(true);
      checkAiStatus().then(ok => { if (alive) setAiDown(!ok); }).catch(() => {});
    };
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      alive = false;
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  // Keep the status dot honest: ask the server whether the model path is usable
  // on mount, so a tripped breaker or an unreachable API reads red before the
  // first message. A failed send flips it too (see send()).
  useEffect(() => {
    let alive = true;
    checkAiStatus().then(ok => { if (alive) setAiDown(!ok); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  async function send(text){
    const q = clampMessage(text ?? input);
    if (!q || busy) return;
    setInput('');
    setStarters(false);
    nearBottomRef.current = true;
    dirtyRef.current = true;
    const gen = genRef.current;
    const stillCurrent = () => genRef.current === gen;
    setMsgs(m => [...m, { id:nid(), role:'user', text:q, at:Date.now() }, { id:nid(), role:'ai', loading:true }]);
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const out = await chat(q, proximityOf(coords, hasFix), ctrl.signal, {
        // Where they are travels as proximity; this adds who they are, what
        // they said they like, and their local time, built on every send so
        // the hour is never stale.
        context: buildChatContext({ user, prefs: readLocalPrefs(user) }),
        hasFix,
      });
      // The traveler may have opened another thread while this was in flight;
      // its answer belongs to the archived one, not to the new screen.
      if (ctrl.signal.aborted || !stillCurrent()){
        if (stillCurrent()) setMsgs(m => m.filter(x => !x.loading));
        return;
      }
      // A reply the model actually produced clears the red dot; a dataset-only
      // answer (breaker armed) leaves it as the mount check set it.
      if (out.source === 'dataset+ai') setAiDown(false);
      const candidates = out.candidates || [];
      // Every result becomes a card; the sheet shows the best three first and
      // keeps the rest one tap away instead of dumping bare names as text.
      const cards = candidates.slice(0, 6).map(c => cardFor(c, spots));
      setMsgs(m => [...m.filter(x => !x.loading), {
        id:nid(), role:'ai', at:Date.now(),
        // The intent is what decides which topic tab lights up and which chips
        // come next, so it has to live on the message, not just in this call.
        intent: out.intent || '',
        text: out.answer || 'I could not find that - ask me about Pangasinan travel.',
        cards,
      }]);
    } catch (e) {
      if (ctrl.signal.aborted){
        if (stillCurrent()) setMsgs(m => [...m.filter(x => !x.loading), { id:nid(), role:'ai', kind:'notice', at:Date.now(), text: 'No reply - the request was stopped. Try again.' }]);
        return;
      }
      if (!stillCurrent()) return;
      setAiDown(true);
      setMsgs(m => [...m.filter(x => !x.loading), {
        id: nid(),
        role: 'ai',
        kind: 'error',
        at: Date.now(),
        text: 'Could not reach LakbAI right now. Please try again.',
        retryPrompt: q,
      }]);
      showToast('LakbAI is busy - try again in a minute', 'error', e.message);
    } finally {
      if (abortRef.current === ctrl){
        abortRef.current = null;
        setBusy(false);
      }
    }
  }

  /** Archive the current thread (already saved) and start a clean one. */
  function newChat(){
    stop();
    abortRef.current = null;
    setBusy(false);
    nearBottomRef.current = true;
    dirtyRef.current = true;
    genRef.current += 1;
    threadRef.current = { id: newThreadId(), created_at: new Date().toISOString() };
    savedSigRef.current = '';
    setMsgs([{ ...WELCOME, at: Date.now() }]);
    setOpenLists(new Set());
    setMenu(false);
  }

  // Saving from a chat card appends a real, data-driven confirmation: the count
  // and the place name come from the account's saved list, never a fixed line.
  async function confirmSaved(card){
    const gen = genRef.current;
    setSavedIds(prev => new Set(prev).add(card.id));
    let count = 1;
    try {
      const r = await listFavorites(user);
      count = (r.data || []).length || 1;
    } catch { /* keep 1: the save itself already succeeded */ }
    if (genRef.current !== gen) return;
    setMsgs(m => [...m, {
      id:nid(), role:'ai', kind:'saved', at:Date.now(),
      saved:{ name: card.name, count },
    }]);
  }

  function openThread(t){
    if (!t) return;
    stop();
    abortRef.current = null;
    setBusy(false);
    nearBottomRef.current = true;
    dirtyRef.current = true;
    genRef.current += 1;
    const messages = withWelcome(t.messages);
    seedUid(messages);
    threadRef.current = { id: t.id, created_at: t.created_at, updated_at: t.updated_at };
    savedSigRef.current = signatureOf(messages, t.id);
    setMsgs(messages);
    setOpenLists(new Set());
    setMenu(false);
  }

  function mic(){
    // A second tap stops an active recognizer instead of spawning another.
    if (listening){ try { recogRef.current?.stop(); } catch { /* ignore */ } return; }
    recogRef.current = startVoiceInput({
      lang: 'en-PH',
      unsupportedMsg: 'Voice input is not supported in this browser',
      onStart: () => setListening(true),
      onResult: text => { setInput(String(text || '').slice(0, MAX_MESSAGE)); inputRef.current?.focus(); },
      onEnd: () => setListening(false),
      onError: msg => showToast(msg, 'error'),
    });
  }

  const lastAi = [...msgs].reverse().find(m => m.role === 'ai' && !m.loading && m.kind !== 'saved' && m.kind !== 'notice' && m.kind !== 'error');
  // What the next chip is for: the place follow-up, or the general beach prompt.
  const followUp = suggestionsFor({ lastAi }).map(s => ({
    ...s,
    icon: CHIP_ICON[s.id] || MapPin,
  }));

  return (
    <main className="chat-screen">
      <div className="chat-layer">
        <header className="chat-head">
          <button type="button" className="icon-btn" aria-label="Back to Home" onClick={() => setTab?.('home')}>
            <ArrowLeft size={18}/>
          </button>

          <div className="h-brand">
            <span className="brand-tile">
              <Logo size={20}/>
              <AiStatusDot online={online} aiDown={aiDown}/>
            </span>
            <div className="h-text">
              <b className="chat-title">LakbAI</b>
              <span className="chat-sub">Your Personal Travel Guide</span>
            </div>
          </div>

          <button
            type="button"
            className="icon-btn"
            aria-label="Chat options"
            data-testid="chat-menu"
            onClick={() => setMenu(m => { if (!m) setStarters(false); return !m; })}
          >
            <EllipsisVertical size={18}/>
          </button>
        </header>

        {menu && (
          <>
            <button type="button" className="menu-scrim" aria-label="Close menu" onClick={() => setMenu(false)}/>
            <div className="chat-menu" role="menu">
              <button type="button" role="menuitem" data-testid="chat-new" onClick={newChat}>
                <span className="chat-menu-ico" aria-hidden="true"><MessageSquarePlus size={15}/></span>
                <span>New chat</span>
              </button>
              {history.length > 0 && (
                <>
                  <div className="chat-menu-div" aria-hidden="true"/>
                  <p className="chat-menu-sec">Recent chats</p>
                  {history.slice(0, 5).map(t => {
                    const active = Boolean(threadRef.current?.id && t.id === threadRef.current.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="menuitem"
                        data-testid="chat-thread"
                        className={active ? 'is-active' : ''}
                        title={t.title || 'Chat'}
                        onClick={() => openThread(t)}
                      >
                        <span className="chat-menu-ico" aria-hidden="true"><History size={14}/></span>
                        <span className="chat-menu-label">{t.title || 'Chat'}</span>
                      </button>
                    );
                  })}
                </>
              )}
              <div className="chat-menu-div" aria-hidden="true"/>
              <button type="button" role="menuitem" onClick={() => { setMenu(false); push({ name:'prefs-edit' }); }}>
                <span className="chat-menu-ico" aria-hidden="true"><SlidersHorizontal size={15}/></span>
                <span>Travel preferences</span>
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenu(false); setTab?.('saved'); }}>
                <span className="chat-menu-ico" aria-hidden="true"><Bookmark size={15}/></span>
                <span>Saved trips</span>
              </button>
            </div>
          </>
        )}

        <div ref={listRef} data-testid="chat-log" className="chat-log" onScroll={onLogScroll}>
          {msgs.map((m, i) => {
            // Show the day divider on the first timestamped message and whenever
            // the calendar date changes between timestamped messages.
            let prevDated = null;
            for (let j = i - 1; j >= 0; j--){
              if (msgs[j]?.at){ prevDated = msgs[j]; break; }
            }
            const startsDay = Boolean(
              m.at && (!prevDated || new Date(m.at).toDateString() !== new Date(prevDated.at).toDateString())
            );
            // One featured place, then a short list; the rest stay one tap away.
            // Threads saved before the sheet existed stored their extra results
            // as "Name - Town" lines; rebuild them into cards instead of
            // leaving history on the old plain list.
            const stored = [...(m.cards || []), ...cardsFromMore(m.more, spots)];
            const list = stored.filter((c, n) => stored.findIndex(x => x.id === c.id) === n);
            const expanded = openLists.has(m.id);
            const rows = list.slice(1);
            const shownRows = expanded ? rows : rows.slice(0, 2);
            const hidden = rows.length - shownRows.length;
            const answer = answerLead(m.text, list.length > 0, list.map(c => c.name));
            return (
              <Fragment key={m.id}>
                {startsDay && <div className="chat-day">{dayLabel(m.at)}</div>}
                {m.loading ? (
                  <div className="chat-ai">
                    <div className="chat-ai-head">
                      <AiAvatar/>
                      <span className="ai-name">LakbAI</span>
                    </div>
                    <span className="shimmer" style={{ fontSize:13 }}>Thinking...</span>
                  </div>
                ) : m.kind === 'saved' ? (
                  <div className="chat-saved" data-testid="saved-to-trips">
                    <div className="chat-saved-bar">
                      <Bookmark size={15} color="var(--primary)"/>
                      <span>Saved to <b>Trips</b></span>
                      <span style={{ color:'var(--muted-ink)' }}>· {m.saved.count} {m.saved.count === 1 ? 'place' : 'places'} saved</span>
                      <button type="button" className="chat-saved-view" onClick={() => setTab?.('saved')}>
                        View Trips <ChevronRight size={13}/>
                      </button>
                    </div>
                    <div className="chat-saved-msg">
                      I've added <b>{m.saved.name}</b> to your Trip.{' '}
                      {m.saved.count === 1
                        ? 'Check your Trips tab to generate your schedule!'
                        : `You now have ${m.saved.count} places saved — open your Trips tab to build the day.`}
                    </div>
                    <button type="button" data-testid="saved-to-trips-go" className="chat-saved-go" onClick={() => setTab?.('saved')}>
                      <Bookmark size={15}/> Go to Trips Tab
                    </button>
                  </div>
                ) : m.kind === 'error' ? (
                  <div className="chat-ai chat-error" data-testid="chat-error">
                    <div className="chat-ai-head">
                      <AiAvatar/>
                      <span className="ai-name">LakbAI</span>
                    </div>
                    <div className="ai-text"><MdText text={m.text}/></div>
                    {m.retryPrompt && (
                      <button
                        type="button"
                        className="quick-action"
                        data-testid="chat-retry"
                        disabled={busy}
                        onClick={() => send(m.retryPrompt)}
                        style={{ marginTop: 8, alignSelf: 'flex-start' }}
                      >
                        Retry
                      </button>
                    )}
                  </div>
                ) : m.role === 'user' ? (
                  <div className="chat-user">
                    <div className="bubble">{m.text}</div>
                    <div className="msg-time">
                      <span>{clock(m.at)}</span>
                      <CheckCheck size={13} color="var(--primary)"/>
                    </div>
                  </div>
                ) : (
                  <div className="chat-ai">
                    <div className="chat-ai-head">
                      <AiAvatar/>
                      <span className="ai-name">LakbAI</span>
                    </div>
                    {answer.kind === 'label' && list.length > 0 ? (
                      <div className="chat-results-eyebrow" data-testid="chat-results-label">
                        <span>{answer.lead ? answer.lead.replace(/:\s*$/, '') : 'Results'}</span>
                        <i>· {list.length} {list.length === 1 ? 'place' : 'places'}</i>
                      </div>
                    ) : (
                      <div className="ai-text"><MdText text={answer.lead}/></div>
                    )}

                    {list.length > 0 && (
                      <>
                        <div className="chat-results" data-testid="chat-results">
                          <ChatHero
                            card={list[0]}
                            coords={coords}
                            hasFix={hasFix}
                            user={user}
                            push={push}
                            showToast={showToast}
                            saved={savedIds.has(list[0].id)}
                            onSaved={confirmSaved}
                            openDirections={openDirections}
                          />
                          {shownRows.map(card => (
                            <ChatRow
                              key={card.id}
                              card={card}
                              coords={coords}
                              hasFix={hasFix}
                              user={user}
                              push={push}
                              showToast={showToast}
                              saved={savedIds.has(card.id)}
                              onSaved={confirmSaved}
                            />
                          ))}
                        </div>

                        {rows.length > 2 && (
                          <button
                            type="button"
                            data-testid="chat-show-more"
                            className="chat-show-more"
                            aria-expanded={expanded}
                            onClick={() => setOpenLists(prev => {
                              const next = new Set(prev);
                              if (next.has(m.id)) next.delete(m.id); else next.add(m.id);
                              return next;
                            })}
                          >
                            {expanded
                              ? <><span>Show less</span> <ChevronDown size={14} style={{ transform:'rotate(180deg)' }}/></>
                              : <><span>Show {hidden} more</span> <ChevronDown size={14}/></>}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>

        <div className="composer">
          <div className="topic-tabs" role="group" aria-label="Chat topics">
            {topicTabs({ lastAi, coords, hasFix }).map(t => (
              <button
                key={t.id}
                type="button"
                aria-pressed={t.active}
                disabled={busy}
                data-testid={'topic-' + t.id}
                className={'topic-tab' + (t.active ? ' is-on' : '')}
                onClick={() => send(t.send)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {starters && (
            <>
              <button type="button" className="menu-scrim" aria-label="Close prompt ideas" onClick={() => setStarters(false)}/>
              <div className="starters" style={{ zIndex: 51 }}>
                {STARTERS.map(s => (
                  <button key={s} type="button" disabled={busy} onClick={() => { setStarters(false); send(s); }}>{s}</button>
                ))}
              </div>
            </>
          )}

          <div className="quick-row">
            {followUp.map(({ icon:Icon, label, send:text }) => (
              <button key={label} type="button" className="quick-action" disabled={busy} onClick={() => send(text)}>
                <Icon size={12}/> {label}
              </button>
            ))}
          </div>

          <div className="composer-pill">
            <button
              type="button"
              className="c-icon"
              aria-label="Prompt ideas"
              onClick={() => setStarters(s => { if (!s) setMenu(false); return !s; })}
            >
              <Plus size={18}/>
            </button>
            <textarea
              ref={inputRef}
              data-testid="chat-input"
              aria-label="Ask a follow up question"
              value={input}
              onChange={e => setInput(e.target.value)}
              maxLength={MAX_MESSAGE}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              placeholder="Ask a follow up question..."
              rows={1}
              className="c-input"
              style={{ resize:'none' }}
            />
            <button
              type="button"
              className="c-icon"
              data-testid="chat-mic"
              aria-label="Voice input"
              onClick={mic}
              style={{ opacity: listening ? .45 : 1 }}
            >
              <Mic size={17}/>
            </button>
            <button
              type="button"
              data-testid="chat-send"
              className={'c-send' + (busy ? ' is-stop' : '')}
              onClick={() => (busy ? stop() : send())}
              aria-label={busy ? 'Stop the answer' : 'Send'}
            >
              {busy ? <Square size={13} fill="currentColor" strokeWidth={0}/> : <ArrowUp size={18}/>}
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
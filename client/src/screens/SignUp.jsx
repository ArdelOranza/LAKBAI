import { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, ArrowRight } from 'lucide-react';
import { useAuth } from '../AuthContext.jsx';
import { friendlyAuthError } from '../authErrors.js';
import { validateSignup } from '../authValidate.js';
import Logo from '../logo.jsx';
import { PrimaryBtn, GoogleBtn, OrDivider, TextField } from '../ui.jsx';

const LABEL = { display:'block', fontSize:12, fontWeight:600, margin:'16px 0 6px' };
const CARD = { background:'#FFFFFF', borderRadius:'28px 28px 0 0', padding:'28px 24px 32px', marginTop:'-24px' };

export default function SignUp({ onAuthed, onSwitchToLogin, onBack }){
  const { signUp, signInWithGoogle, configured } = useAuth();
  const [form, setForm] = useState({ email:'', password:'', confirm:'' });
  const [show, setShow] = useState({ password:false, confirm:false });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setErr(null); };

  // Clear busy on bfcache restore or Android Custom Tab dismiss so buttons never lock up.
  useEffect(() => {
    const clear = () => setBusy(false);
    const onVis = () => { if (document.visibilityState === 'visible') setBusy(false); };
    window.addEventListener('pageshow', clear);
    window.addEventListener('focus', clear);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pageshow', clear);
      window.removeEventListener('focus', clear);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  // Enter submits the form (no <form>, so wire it explicitly).
  const onEnter = e => { if (e.key === 'Enter'){ e.preventDefault(); submit(); } };
  async function submit(){
    if (busy || !configured) return;
    const v = validateSignup(form);
    if (!v.ok) { setErr(v); return; }
    setBusy(true); setErr(null);
    let res;
    try { res = await signUp(form.email, form.password); }
    catch (e) { res = { error: friendlyAuthError(String(e?.message || e)) }; }
    finally { setBusy(false); }
    if (res.error) setErr({ field:null, message:res.error, detail:res.detail });
    else onAuthed(res.needsConfirm ? 'confirm' : 'signup', res.detail, form.email);
  }
  async function google(){
    if (busy || !configured) return;
    setBusy(true); setErr(null);
    let res;
    try { res = await signInWithGoogle(); }
    catch (e) { res = { error: friendlyAuthError(String(e?.message || e)) }; }
    // On success the browser leaves for Google; keep busy true unless it failed.
    if (res?.error){
      setBusy(false);
      setErr({ field:null, message: /not enabled|provider/i.test(res.error)
        ? 'Google sign-in isn’t available right now. Use your email to sign up.'
        : res.error });
    }
  }
  const EyeToggle = ({ k }) => <button type="button" className="field-btn" onClick={() => setShow(s => ({ ...s, [k]: !s[k] }))} aria-label={'Toggle ' + k}>{show[k] ? <EyeOff size={16}/> : <Eye size={16}/>}</button>;
  const field = (k, label, type, eye, autoComplete) => (
    <div>
      <label style={LABEL} htmlFor={'signup-' + k}>{label}</label>
      <TextField
        id={'signup-' + k}
        testid={'signup-' + k}
        type={eye ? (show[k] ? 'text' : 'password') : type}
        autoComplete={autoComplete}
        value={form[k]}
        onChange={e => set(k, e.target.value)}
        onKeyDown={onEnter}
        disabled={!configured || busy}
        trailing={eye ? <EyeToggle k={k}/> : null}
      />
    </div>
  );
  return (
    <main style={{ flex:1, overflowY:'auto', background:'#F7FAFF' }}>
      <div style={{ position:'relative', display:'grid', placeItems:'center', padding:'44px 0 28px' }}>
        {onBack && (
          <button type="button" className="icon-btn" data-testid="back-btn" onClick={onBack} aria-label="Back" style={{ position:'absolute', top:16, left:16 }}>
            <ArrowLeft size={18}/>
          </button>
        )}
        <Logo size={72}/>
      </div>
      <section style={CARD}>
        <h1 style={{ textAlign:'center' }}>Create an Account</h1>
        <p style={{ textAlign:'center', color:'var(--muted-ink)', fontSize:14 }}>Sign up to unlock your personal AI travel guide.</p>
        {!configured && (
          <p data-testid="auth-unconfigured" style={{ textAlign:'center', fontSize:12, color:'var(--muted-ink)', margin:'0 0 12px' }}>
            Auth isn’t configured yet. Add your Supabase keys to .env to enable sign-in.
          </p>
        )}
        <div style={{ marginTop:18 }}><GoogleBtn onClick={google} disabled={busy || !configured}/></div>
        <OrDivider/>
        {field('email', 'Email Address', 'email', false, 'email')}
        {field('password', 'Password', 'password', true, 'new-password')}
        {field('confirm', 'Confirm Password', 'password', true, 'new-password')}
        {err && <p data-testid="signup-error" style={{ color:'var(--accent)', fontSize:13, margin:'12px 0 0' }}>{err.message}{err.detail ? ' - ' + err.detail : ''}</p>}
        <div style={{ marginTop:20 }}><PrimaryBtn testid="signup-send" disabled={busy || !configured} onClick={submit}>Sign Up <ArrowRight size={17}/></PrimaryBtn></div>
        <p style={{ textAlign:'center', marginTop:16, fontSize:14 }}>
          Already have an account? <b><button type="button" data-testid="switch-login" style={{ background:'none', border:'none', padding:0, color:'var(--primary)', font:'inherit', cursor:'pointer' }} onClick={onSwitchToLogin}>Log In</button></b>
        </p>
      </section>
    </main>
  );
}

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, User, Mail, Phone, Check } from 'lucide-react';
import { useAuth } from '../AuthContext.jsx';
import { loadPrefs } from '../prefs.js';
import { saveProfile } from '../store.js';

const initialsOf = (name, email) => {
  const src = String(name || '').trim() || String(email || '').split('@')[0];
  const parts = src.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || 'L') + (parts[1]?.[0] || '')).toUpperCase();
};

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** Center-crop and compress an image file to a 256x256 JPEG data URL. */
function compressAvatar(file){
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        try {
          const size = 256;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          const side = Math.min(img.width, img.height);
          const sx = Math.floor((img.width - side) / 2);
          const sy = Math.floor((img.height - side) / 2);
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        } catch {
          resolve(String(reader.result || ''));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export default function ProfileEdit({ pop, showToast, user }){
  const { user: authUser } = useAuth();
  const u = user || authUser;
  const email = u?.email || '';
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [avatar, setAvatar] = useState('');
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirtyRef = useRef({ name: false, phone: false, avatar: false });
  const mountedRef = useRef(true);
  const fileRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    dirtyRef.current = { name: false, phone: false, avatar: false };
    setHydrated(false);
    loadPrefs(u)
      .then(p => {
        if (!alive) return;
        if (!dirtyRef.current.name) setName(p?.display_name || '');
        if (!dirtyRef.current.phone) setPhone(p?.phone || '');
        if (!dirtyRef.current.avatar) setAvatar(p?.avatar_url || '');
        setHydrated(true);
      })
      .catch(() => { if (alive) setHydrated(true); });
    return () => { alive = false; };
  }, [u?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onPickAvatar(e){
    const file = e.target?.files?.[0];
    if (e.target) e.target.value = '';
    if (!file) return;
    if (!ALLOWED_TYPES.has(file.type)) {
      showToast('Use a JPEG, PNG, or WebP image', 'error');
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      showToast('Photo must be under 5 MB', 'error');
      return;
    }
    try {
      const dataUrl = await compressAvatar(file);
      if (!mountedRef.current) return;
      dirtyRef.current.avatar = true;
      setAvatar(dataUrl);
    } catch {
      showToast('Could not load that image', 'error');
    }
  }

  async function save(){
    if (busy || !hydrated) return;
    setBusy(true);
    let res;
    try {
      res = await saveProfile(u, {
        display_name: name.trim() || null,
        phone: phone.trim() || null,
        avatar_url: avatar || null,
      });
    } catch (e) {
      res = { error: String(e?.message || e) };
    } finally {
      if (mountedRef.current) setBusy(false);
    }
    if (!mountedRef.current) return;
    if (res?.error) { showToast('Could not save profile', 'error', res.error); return; }
    showToast('Profile updated');
    pop();
  }

  return (
    <main style={{ flex:1, overflowY:'auto', overflowX:'hidden' }}>
      <div className="pane" style={{ paddingTop:16 }}>
        <button type="button" className="icon-btn" data-testid="back-btn" onClick={pop} aria-label="Back"><ArrowLeft size={18}/></button>
      </div>

      <div className="pane" style={{ paddingTop:18, textAlign:'center' }}>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={onPickAvatar}
          style={{ display:'none' }}
          aria-label="Choose profile photo"
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          aria-label="Change profile photo"
          style={{ position:'relative', width:96, height:96, margin:'0 auto', padding:0, border:'none', background:'none', borderRadius:'50%', display:'block' }}
        >
          {avatar ? (
            <img
              src={avatar}
              alt="Profile"
              style={{ width:96, height:96, borderRadius:'50%', objectFit:'cover', display:'block', border:'2px solid #E2E8F0' }}
            />
          ) : (
            <div aria-hidden="true" style={{ width:96, height:96, borderRadius:'50%', background:'var(--primary)', color:'#fff', display:'grid', placeItems:'center', fontSize:28, fontWeight:800 }}>
              {initialsOf(name, email)}
            </div>
          )}
          <span aria-hidden="true" style={{ position:'absolute', right:2, bottom:2, width:30, height:30, borderRadius:'50%', background:'var(--primary)', border:'3px solid #fff', color:'#fff', display:'grid', placeItems:'center' }}>
            <Camera size={14}/>
          </span>
        </button>
        <div style={{ display:'flex', justifyContent:'center', gap:14, marginTop:10 }}>
          <button type="button" onClick={() => fileRef.current?.click()} style={{ background:'none', border:'none', color:'var(--primary)', fontSize:12.5, fontWeight:600, padding:'4px 8px' }}>
            Change Profile Photo
          </button>
          {avatar && (
            <button type="button" onClick={() => { dirtyRef.current.avatar = true; setAvatar(''); }} style={{ background:'none', border:'none', color:'var(--muted-ink)', fontSize:12.5, fontWeight:600, padding:'4px 8px' }}>
              Remove
            </button>
          )}
        </div>
      </div>

      <div className="pane" style={{ paddingTop:6 }}>
        <div className="label">Full name</div>
        <label className="field">
          <input data-testid="profile-name" value={name} onChange={e => { dirtyRef.current.name = true; setName(e.target.value); }} placeholder="Your full name"/>
          <span className="fi"><User size={17}/></span>
        </label>

        <div className="label">Email address</div>
        <label className="field" style={{ opacity:.75 }}>
          <input value={email} readOnly aria-label="Email address"/>
          <span className="fi"><Mail size={17}/></span>
        </label>

        <div className="label">Contact number</div>
        <label className="field">
          <input data-testid="profile-phone" value={phone} onChange={e => { dirtyRef.current.phone = true; setPhone(e.target.value); }} placeholder="+63 9XX XXX XXXX" inputMode="tel"/>
          <span className="fi"><Phone size={17}/></span>
        </label>

        <div style={{ marginTop:26, paddingBottom:20 }}>
          <button type="button" data-testid="profile-save" className="primary-btn" disabled={busy || !hydrated} onClick={save}>
            {busy ? 'Saving…' : 'Save Changes'} <Check size={17}/>
          </button>
        </div>
      </div>
    </main>
  );
}

import { supabase } from './supabaseClient.js';

export const TAGS = ['Beaches','Food & Dining','History','Nature','Cafés','Hidden Gems','Hiking & Camping','Island Hopping','Local Markets','Photography','Nightlife','Cultural Sites','Budget Travel','Road Trips','Museums','Waterfalls'];

const KEY = 'lakbai.prefs';
const keyFor = user => (user && user.id ? `lakbai.prefs:${user.id}` : KEY);
export function readLocalPrefs(user){
  try {
    const raw = localStorage.getItem(keyFor(user));
    if (raw != null){
      const v = JSON.parse(raw || '[]');
      if (Array.isArray(v)) return v;
    }
  } catch { /* ignore invalid JSON */ }
  return [];
}
export function writeLocalPrefs(tags, user){
  try {
    localStorage.setItem(keyFor(user), JSON.stringify(tags || []));
    // A signed-in save supersedes the shared legacy key; clear it so another
    // account on this device can't read this user's interests back.
    if (user && user.id) localStorage.removeItem(KEY);
  } catch { /* storage full: best effort */ }
}
export function toggleTag(current, tag){ return current.includes(tag) ? current.filter(t => t !== tag) : [...current, tag]; }
export async function savePrefs(user, tags){
  writeLocalPrefs(tags, user);
  if (!supabase || !user) return {};
  try {
    const { error } = await supabase.from('profiles').upsert({ id: user.id, preferences: tags });
    if (error) return { error: typeof error === 'string' ? error : (error.message || String(error)) };
    return {};
  } catch (e) {
    return { error: e && e.message ? String(e.message) : String(e || 'Could not save preferences') };
  }
}
export async function loadPrefs(user){
  if (supabase && user){
    try {
      const { data, error } = await supabase.from('profiles').select('preferences,display_name,phone').eq('id', user.id).maybeSingle();
      if (!error && data){
        // A profile row is authoritative; even an empty preferences array
        // (cleared remotely) must overwrite the local copy.
        writeLocalPrefs(data.preferences || [], user);
        return data;
      }
    } catch { /* transient network failure: fall back to local prefs */ }
  }
  return { preferences: readLocalPrefs(user), display_name: null, phone: null };
}

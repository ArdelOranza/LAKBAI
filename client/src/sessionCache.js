export function sessionGet(key){
  try {
    const v = sessionStorage.getItem(key);
    return v ? JSON.parse(v) : null;
  } catch { return null; }
}
export function sessionSet(key, value){
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* full storage: ignore */ }
}
export function sessionClear(){
  try {
    const keys = [];
    for (let i = 0; i < sessionStorage.length; i++){
      const k = sessionStorage.key(i);
      if (k && k.startsWith('lakbai.')) keys.push(k);
    }
    for (const k of keys) sessionStorage.removeItem(k);
  } catch { /* ignore */ }
}

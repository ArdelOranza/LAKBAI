/**
 * Reliable share helper for Web + Android Capacitor APK.
 *
 * 1. Inside the Android APK, opens the native Android share sheet via
 *    `window.LakbAIShare.share(title, text, url)`.
 * 2. On supported browsers, opens the Web Share API (`navigator.share`).
 * 3. On AbortError (user cancelled the sheet), exits silently.
 * 4. Otherwise copies to clipboard (`navigator.clipboard.writeText`, then a
 *    mobile-safe `document.execCommand('copy')` textarea fallback).
 * 5. Last resort on locked-down non-HTTPS WebViews: shows a copyable prompt.
 */
export async function shareLink({ title = 'LakbAI', text = '', url = '' } = {}){
  const safeTitle = String(title || 'LakbAI').trim();
  const safeText = String(text || '').trim();
  const link = String(url || '').trim();
  const toCopy = safeText && link ? `${safeText} ${link}` : (link || safeText || safeTitle);

  // 1. Native Android Capacitor bridge (Intent.ACTION_SEND chooser)
  if (typeof window !== 'undefined' && window.LakbAIShare && typeof window.LakbAIShare.share === 'function'){
    try {
      const ok = window.LakbAIShare.share(safeTitle, safeText, link);
      if (ok !== false) return { ok: true, method: 'share' };
    } catch { /* fall through to Web Share / clipboard */ }
  }

  // 2. Native Web Share API
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function'){
    const payload = { title: safeTitle };
    if (safeText) payload.text = safeText;
    if (link) payload.url = link;
    try {
      await navigator.share(payload);
      return { ok: true, method: 'share' };
    } catch (err) {
      if (err && err.name === 'AbortError') return { ok: false, cancelled: true };
      // Fall through to clipboard copy when Web Share is blocked or unsupported.
    }
  }

  // 3. Modern async Clipboard API
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function'){
    try {
      await navigator.clipboard.writeText(toCopy);
      return { ok: true, method: 'copy' };
    } catch { /* fall through to execCommand fallback */ }
  }

  // 4. Mobile-safe execCommand('copy') fallback (works on http:// LAN dev)
  if (typeof document !== 'undefined' && document.body){
    try {
      const ta = document.createElement('textarea');
      ta.value = toCopy;
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      ta.setAttribute('aria-hidden', 'true');
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, toCopy.length); } catch { /* ignore */ }
      const copied = Boolean(document.execCommand && document.execCommand('copy'));
      ta.remove();
      if (copied) return { ok: true, method: 'copy' };
    } catch { /* ignore */ }
  }

  // 5. Last resort so tapping Share is never a dead button
  if (typeof window !== 'undefined' && typeof window.prompt === 'function'){
    try {
      window.prompt('Copy this link to share:', toCopy);
      return { ok: true, method: 'prompt' };
    } catch { /* ignore */ }
  }

  return { ok: false, error: 'Could not share or copy link' };
}

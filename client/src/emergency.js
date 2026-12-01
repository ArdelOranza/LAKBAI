/** Phone and map links for the emergency screen. Pure string work so it can be tested. */

/** Normalise a Philippine number into a tel: URI (+63 for local landlines/mobiles). */
export function telHref(number){
  const raw = String(number ?? '').trim();
  const stripped = raw.replace(/[^\d+]/g, '');
  const hasLeadingPlus = stripped.startsWith('+');
  const digits = stripped.replace(/\+/g, '');
  if (!digits) return null;
  if (hasLeadingPlus) return 'tel:+' + digits;
  if (digits.length <= 3) return 'tel:' + digits;      // 911, 143
  if (digits.startsWith('0')) return 'tel:+63' + digits.slice(1);
  if (digits.startsWith('63') && digits.length >= 10) return 'tel:+' + digits;
  return 'tel:' + digits;
}

/** Human "1.2 km away" / "400 m away". */
export function awayLabel(km){
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0) return '';
  const meters = Math.round(km * 1000);
  return meters < 1000 ? meters + ' m away' : km.toFixed(1) + ' km away';
}
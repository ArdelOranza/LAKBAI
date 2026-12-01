const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const two = n => String(n).padStart(2, '0');
const MONTH_NAME = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE_RANGE_RE = new RegExp(`\\b(${MONTH_NAME})\\.?\\s+(\\d{1,2})\\b(?:\\s*[–—-]\\s*(?:(${MONTH_NAME})\\.?\\s+)?(\\d{1,2})\\b)?`, 'i');

export function dateRange(text){
  const m = String(text || '').match(DATE_RANGE_RE);
  if (!m) return null;
  const a = m[1].toUpperCase() + ' ' + m[2];
  return m[4] ? a + ' – ' + (m[3] || m[1]).toUpperCase() + ' ' + m[4] : a;
}

/** "DEC 01 – DEC 09" from structured month/day fields; null when unknown. */
export function shortDate(month, day, endMonth, endDay){
  if (!month || !day || !MONTHS[month - 1]) return null;
  const start = MONTHS[month - 1] + ' ' + two(day);
  if (!endDay) return start;
  const endMon = MONTHS[(endMonth || month) - 1];
  if (!endMon) return start;
  const end = endMon + ' ' + two(endDay);
  return end === start ? start : start + ' – ' + end;
}

/** Banner-friendly date for a festival object (month/day), not its prose label. */
export function bannerDate(festival){
  if (!festival) return null;
  if (festival.vague) {
    const startMon = festival.month ? MONTHS[festival.month - 1] : null;
    if (!startMon) return null;
    const endMon = festival.endMonth ? MONTHS[festival.endMonth - 1] : null;
    return endMon && endMon !== startMon ? `${startMon} – ${endMon}` : startMon;
  }
  return shortDate(festival.month, festival.day, festival.endMonth, festival.endDay);
}
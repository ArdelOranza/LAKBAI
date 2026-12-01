function startOfLocalDay(value){
  if (typeof value === 'string'){
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.0+)?(?:Z|\+00:00))?$/i.exec(value.trim());
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return NaN;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function planStatus(startsAt, now = new Date()){
  if (!startsAt) return null;
  const planDay = startOfLocalDay(startsAt);
  const today = startOfLocalDay(now);
  if (Number.isNaN(planDay) || Number.isNaN(today)) return null;
  if (today < planDay) return 'Upcoming';
  if (today > planDay) return 'Completed';
  return 'Active';
}

export function matchesFilter(status, filterKey){
  if (filterKey === 'all') return true;
  if (!status) return false;
  if (filterKey === 'active') return status === 'Active' || status === 'Upcoming';
  if (filterKey === 'past') return status === 'Completed';
  return true;
}

export const STATUS_FILTERS = [['All','all'],['Active','active'],['Past','past']];

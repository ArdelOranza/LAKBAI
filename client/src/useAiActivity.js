import { useEffect, useState } from 'react';
import { aiBusy, subscribeAiActivity } from './aiActivity.js';

/** True while at least one AI request is in flight. */
export function useAiActivity(){
  const [active, setActive] = useState(aiBusy);
  useEffect(() => subscribeAiActivity(setActive), []);
  return active;
}
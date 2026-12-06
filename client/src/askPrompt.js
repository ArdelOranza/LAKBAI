/**
 * The draft the place popup hands to the Chat tab. Naming the place (and its
 * town) is what makes the reply about *this* spot instead of a generic answer.
 * The town's province is pinned to Pangasinan unless it is already there.
 */
export function askPrompt(spot){
  const name = String(spot?.name || '').trim() || 'this place';
  const town = String(spot?.town || '').trim();
  const where = !town ? '' : (/pangasinan/i.test(town) ? ` in ${town}` : ` in ${town}, Pangasinan`);
  return `Tell me about ${name}${where}. What should I know before I visit?`;
}

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// 41c1474 broke long unbroken review strings anywhere so they wrap inside their
// card. This guard extends the same treatment to every other card: the rule is
// declared once on the app root, where overflow-wrap/word-break inherit to all
// descendants. Cards that truncate a single line on purpose (white-space:nowrap
// + text-overflow:ellipsis) are unaffected, because nowrap still wins.
describe('long unbroken text wraps on every card', () => {
  const css = readFileSync('src/index.css', 'utf8');

  it('declares the wrap guard on the app root so all cards inherit it', () => {
    expect(css).toMatch(/#root\{[^}]*overflow-wrap:anywhere/);
    expect(css).toMatch(/#root\{[^}]*word-break:break-word/);
  });
});

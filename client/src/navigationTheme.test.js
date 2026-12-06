import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The in-app directions screen follows the LakbAI theme (#0066FF). It must not
// fall back to the old Google-Maps navigation green.
describe('directions screen uses the theme blue', () => {
  const css = readFileSync('src/index.css', 'utf8');

  it('paints the maneuver banner with the brand blue', () => {
    const navCard = /\.nav-card\{[^}]*\}/.exec(css)?.[0] || '';
    expect(navCard).toContain('background:var(--primary)');
    expect(navCard).not.toMatch(/#0f6b3a/i);
  });

  it('paints the "Then" strip with the brand blue', () => {
    const thenStrip = /\.nav-then-strip\{[^}]*\}/.exec(css)?.[0] || '';
    expect(thenStrip).toContain('background:var(--primary-strong)');
  });

  it('keeps no navigation green anywhere in the stylesheet', () => {
    expect(css).not.toMatch(/#0f6b3a/i);
    expect(css).not.toMatch(/#0b542d/i);
    expect(css).not.toMatch(/\.nav-eta b\.is-live\{[^}]*#15803d/i);
    expect(css).not.toMatch(/\.nav-trip-fill\.is-done\{[^}]*#15803d/i);
  });

  it('keeps the Then label unclipped and uses a dot-only GPS puck', () => {
    const thenTag = /\.nav-then-tag\{[^}]*\}/.exec(css)?.[0] || '';
    const thenTxt = /\.nav-then-txt\{[^}]*\}/.exec(css)?.[0] || '';
    expect(thenTag).toContain('flex:0 0 auto');
    expect(thenTag).toContain('white-space:nowrap');
    expect(thenTxt).toContain('flex:1 1 auto');
    expect(thenTxt).toContain('min-width:0');
    expect(css).not.toContain('.route-puck-cone');
  });
});

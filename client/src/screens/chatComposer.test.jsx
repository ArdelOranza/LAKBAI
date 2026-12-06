// @vitest-environment happy-dom
// The chat composer grows with what the traveller writes (up to a cap), shrinks
// back when the text is cleared, wraps long text instead of scrolling sideways,
// and never shows a resize grip.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

const cloud = vi.hoisted(() => {
  const state = { pending: [] };
  return {
    state,
    supabase: {
      from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: () => new Promise(resolve => state.pending.push(resolve)) }) }) }) }),
      upsert: () => Promise.resolve({ error: null }),
      insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }),
    },
  };
});

vi.mock('../supabaseClient.js', () => ({ supabase: cloud.supabase }));
vi.mock('../api.js', () => ({ chat: vi.fn(async () => ({ answer: '', candidates: [] })) }));
vi.mock('../store.js', () => ({
  saveFavorite: vi.fn(async () => ({})),
  listFavorites: vi.fn(async () => ({ data: [] })),
}));
vi.mock('../spots.js', () => ({ fetchSpots: vi.fn(async () => []) }));

import ChatTab from './ChatTab.jsx';

// A real textarea reports scrollHeight = max(content, clientHeight): it can
// never be shorter than the box's current height. That is exactly what makes a
// naive autosizer grow but never shrink. This model reproduces it so the test
// fails against the naive code.
function scrollModel(box){
  let content = 0;
  Object.defineProperty(box, 'scrollHeight', {
    configurable: true,
    get(){
      const fixed = parseInt(box.style.height, 10);
      return Math.max(content, Number.isFinite(fixed) ? fixed : 0);
    },
  });
  return async (text, ch) => {
    content = ch;
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await React.act(async () => {
      setValue.call(box, text);
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
}

async function mount(){
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(<ChatTab user={{ id: 'u1' }} coords={{ lng: 120.2, lat: 16.0 }} push={() => {}} setTab={() => {}} showToast={() => {}} />);
  });
  return { container, root };
}

describe('ChatTab composer autosize', () => {
  beforeEach(() => localStorage.clear());

  it('is a wrapping textarea, not a single-line input, with no resize grip', async () => {
    const { container, root } = await mount();
    const box = container.querySelector('[data-testid="chat-input"]');
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.style.resize).toBe('none');
    await React.act(async () => root.unmount());
    container.remove();
  });

  it('grows with the text up to a cap, then scrolls vertically with no horizontal scroll', async () => {
    const { container, root } = await mount();
    const box = container.querySelector('[data-testid="chat-input"]');
    const type = scrollModel(box);

    // A couple of lines: the box is exactly as tall as the content.
    await type('where is the nearest beach', 58);
    expect(box.style.height).toBe('58px');
    expect(box.style.overflowY).toBe('hidden');

    // A wall of text: the box stops at the cap and scrolls instead.
    await type('x'.repeat(2000), 900);
    expect(box.style.height).toBe('120px');
    expect(box.style.overflowY).toBe('auto');
    expect(box.style.overflowX).toBe('hidden');

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('shrinks back to one line when the text is cleared (e.g. after sending)', async () => {
    const { container, root } = await mount();
    const box = container.querySelector('[data-testid="chat-input"]');
    const type = scrollModel(box);

    await type('x'.repeat(2000), 900);
    expect(box.style.height).toBe('120px');

    await type('', 20);
    expect(box.style.height).toBe('38px');
    expect(box.style.overflowY).toBe('hidden');

    await React.act(async () => root.unmount());
    container.remove();
  });
});

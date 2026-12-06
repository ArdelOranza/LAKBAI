// @vitest-environment happy-dom
// The Chat tab accepts a draft handed over from a place ("Ask LakbAI").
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

const DRAFT = 'Tell me about Villasis Plaza in Villasis, Pangasinan. What should I know before I visit?';

describe('ChatTab ask hand-off', () => {
  beforeEach(() => localStorage.clear());

  it('pre-fills the message box from a draft and consumes it once', async () => {
    const onAskUsed = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await React.act(async () => {
      root.render(
        <ChatTab user={{ id: 'u1' }} coords={{ lng: 120.2, lat: 16.0 }} push={() => {}} setTab={() => {}} showToast={() => {}} ask={DRAFT} onAskUsed={onAskUsed}/>
      );
    });

    const input = container.querySelector('[data-testid="chat-input"]');
    expect(input.value).toBe(DRAFT);
    expect(onAskUsed).toHaveBeenCalledTimes(1);

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('leaves the box empty when no draft is handed over', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await React.act(async () => {
      root.render(
        <ChatTab user={{ id: 'u1' }} coords={{ lng: 120.2, lat: 16.0 }} push={() => {}} setTab={() => {}} showToast={() => {}}/>
      );
    });

    expect(container.querySelector('[data-testid="chat-input"]').value).toBe('');

    await React.act(async () => root.unmount());
    container.remove();
  });
});

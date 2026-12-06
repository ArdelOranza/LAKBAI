// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

const CANDIDATES = [
  { name: 'Patar White Sand Beach', hint: 'Bolinao', rating: '4.8', reviews: '351', description: 'Description of place one.', lng: 120.1, lat: 16.1 },
  { name: 'Bolinao Falls', hint: 'Bolinao', rating: '4.5', reviews: '75', description: 'Description of place two.', lng: 120.09, lat: 16.11 },
  { name: 'Cape Bolinao Lighthouse', hint: 'Bolinao', rating: '4.4', reviews: '597', lng: 120.08, lat: 16.12 },
  { name: 'Enchanted Cave', hint: 'Bolinao', rating: '4.2', reviews: '794', lng: 120.07, lat: 16.13 },
  { name: 'Rock View Beach', hint: 'Bolinao', rating: '4.1', reviews: '580', lng: 120.06, lat: 16.14 },
];

const BULLETS = CANDIDATES.map(c => `- **${c.name}** (${c.hint} · ${c.rating}★ · ${c.reviews} reviews) — Description of place one.`).join('\n');

vi.mock('../chatStore.js', () => ({
  latestThread: vi.fn(async () => null),
  listThreads: vi.fn(async () => []),
  saveThread: vi.fn(async (user, thread) => thread),
  cleanMessages: (messages) => messages,
  cachedThreads: () => [],
  threadTitle: () => 'Chat',
}));
vi.mock('../api.js', () => ({
  chat: vi.fn(async () => ({ answer: `Closest to you:\n${BULLETS}`, candidates: [...CANDIDATES] })),
}));
vi.mock('../store.js', () => ({
  saveFavorite: vi.fn(async () => ({})),
  listFavorites: vi.fn(async () => ({ data: [] })),
}));
vi.mock('../spots.js', () => ({ fetchSpots: vi.fn(async () => []) }));

import ChatTab from './ChatTab.jsx';
import { listThreads } from '../chatStore.js';
import { chat } from '../api.js';
import { fetchSpots } from '../spots.js';

function click(el){
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
}

async function mountChat(extra = {}){
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(<ChatTab user={{ id: 'u1' }} coords={{ lng: 120.2, lat: 16.0 }} push={() => {}} setTab={() => {}} showToast={() => {}} {...extra} />);
  });
  await React.act(async () => { await Promise.resolve(); });
  return { container, root };
}

async function ask(container){
  const input = container.querySelector('[data-testid="chat-input"]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  await React.act(async () => {
    setter.call(input, 'beaches please');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await React.act(async () => {
    click(container.querySelector('[data-testid="chat-send"]'));
    await Promise.resolve();
  });
  await React.act(async () => { await Promise.resolve(); });
}

async function renderChat(){
  const mounted = await mountChat();
  await ask(mounted.container);
  return mounted;
}

const rows = c => c.querySelectorAll('[data-testid="chat-row"]');

describe('chat result sheet', () => {
  it('leads with one featured card and two refined rows, not a wall of prose', async () => {
    const { container, root } = await renderChat();

    expect(container.querySelector('[data-testid="chat-results"]')).toBeTruthy();

    const hero = container.querySelector('[data-testid="chat-card"]');
    expect(hero).toBeTruthy();
    expect(hero.textContent).toContain('Patar White Sand Beach');
    expect(hero.textContent).toContain('351');
    expect(hero.textContent).toContain('Description of place one.');

    expect(rows(container).length).toBe(2);
    expect(container.textContent).toContain('Closest to you');
    expect(container.textContent).toContain('5 places');
    // The duplicated bullet dump is gone; the cards carry it instead.
    expect(container.textContent).not.toContain('Description of place one. (Bolinao');

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('reveals the remaining places on request, and collapses again', async () => {
    const { container, root } = await renderChat();

    const more = container.querySelector('[data-testid="chat-show-more"]');
    expect(more).toBeTruthy();
    expect(more.textContent).toContain('Show 2 more');

    await React.act(async () => { click(more); });
    expect(rows(container).length).toBe(4);
    expect(container.textContent).toContain('Rock View Beach');
    expect(container.querySelector('[data-testid="chat-show-more"]').textContent).toContain('Show less');

    await React.act(async () => { click(container.querySelector('[data-testid="chat-show-more"]')); });
    expect(rows(container).length).toBe(2);

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('gives every row a working save control', async () => {
    const { container, root } = await renderChat();
    expect(container.querySelectorAll('[data-testid="chat-row-save"]').length).toBe(2);

    await React.act(async () => {
      click(container.querySelector('[data-testid="chat-row-save"]'));
      await Promise.resolve();
    });

    const text = container.textContent;
    expect(text).toContain('Saved to Trips');
    expect(text).toContain("I've added Bolinao Falls to your Trip");

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('keeps the real photo when a chat card opens its detail page', async () => {
    // A chat card carries the server's Wikimedia photo in `photos`. The detail
    // page used to be built from name/coords only, so it fell back to a Mapbox
    // static map even though the card showed the real photo.
    const photo = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/42/Lingayen_Beach.jpg/960px-Lingayen_Beach.jpg';
    fetchSpots.mockResolvedValueOnce([
      { id: 'lingayen-beach', name: 'Lingayen Beach & Lingayen Baywalk', town: 'Lingayen', lng: 120.23, lat: 16.03, categories: ['Beaches'], photos: [] },
    ]);
    chat.mockResolvedValueOnce({
      answer: 'A beach for you:',
      candidates: [{ name: 'Lingayen Beach & Lingayen Baywalk', hint: 'Lingayen', lng: 120.23, lat: 16.03, photos: [photo], photoSource: 'wikimedia' }],
    });
    const push = vi.fn();
    const { container, root } = await mountChat({ push });
    await ask(container);

    const hero = container.querySelector('[data-testid="chat-card"]');
    await React.act(async () => { click(hero); });

    const place = push.mock.calls.at(-1)[0].place;
    expect(place.name).toBe('Lingayen Beach & Lingayen Baywalk');
    expect(place.photos).toEqual([photo]);
    expect(place.photo).toBe(photo);
    expect(place.photoSource).toBe('wikimedia');

    fetchSpots.mockResolvedValue([]);
    await React.act(async () => root.unmount());
    container.remove();
  });

  it('guides from a chat card inside the app instead of opening Google Maps', async () => {
    const openDirections = vi.fn();
    const { container, root } = await mountChat({ openDirections });
    await ask(container);

    const drive = container.querySelector('[aria-label="Drive to Patar White Sand Beach"]');
    expect(drive).toBeTruthy();
    await React.act(async () => { click(drive); });

    expect(openDirections).toHaveBeenCalledTimes(1);
    expect(openDirections.mock.calls[0][0]).toMatchObject({ name: 'Patar White Sand Beach' });

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('renders a saved thread from before the change with the same sheet', async () => {
    listThreads.mockResolvedValueOnce([{
      id: 't-old',
      created_at: new Date().toISOString(),
      messages: [
        { id: 'm1', role: 'user', at: 1, text: 'beaches' },
        {
          id: 'm2', role: 'ai', at: 2,
          text: 'Closest to you:\n- **Patar White Sand Beach** (Bolinao · 4.8★) — Description of place one.',
          cards: [{ id: 'patar', name: 'Patar White Sand Beach', hint: 'Bolinao', lng: 120.1, lat: 16.1, description: 'Description of place one.' }],
          more: ['Bolinao Falls — Bolinao', 'Cape Bolinao Lighthouse — Bolinao'],
        },
      ],
    }]);

    const { container, root } = await mountChat();

    expect(container.querySelector('[data-testid="chat-results"]')).toBeTruthy();
    expect(rows(container).length).toBe(2);
    expect(container.textContent).toContain('3 places');
    expect(container.textContent).toContain('Cape Bolinao Lighthouse');
    // The old plain-text list is gone; the cards carry the same places.
    expect(container.querySelector('[data-testid="chat-more"]')).toBeNull();

    await React.act(async () => root.unmount());
    container.remove();
  });

  it('sends where the traveler is and what they like with the question', async () => {
    localStorage.setItem('lakbai.prefs:u1', JSON.stringify(['Beaches', 'Food & Dining']));
    const { container, root } = await renderChat();

    expect(chat).toHaveBeenCalledWith(
      'beaches please',
      expect.any(String),
      expect.anything(),
      expect.objectContaining({
        context: expect.stringContaining('Interests: Beaches, Food & Dining'),
        hasFix: true,
      }),
    );
    expect(chat.mock.calls.at(-1)[3].context).not.toContain('lakbai.prefs');

    await React.act(async () => root.unmount());
    container.remove();
    localStorage.removeItem('lakbai.prefs:u1');
  });
});

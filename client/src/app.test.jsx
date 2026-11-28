// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

const auth = vi.hoisted(() => ({ state: { user: null, loading: true, recovery: false } }));
vi.mock('./AuthContext.jsx', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => auth.state,
}));
// Any screen crash under test (Logo exploded) must land in the screen fallback,
// not take the whole shell down.
vi.mock('./logo.jsx', () => ({
  default: function ExplodingLogo(){ throw new Error('boom'); },
}));

import App, { ScreenErrorBoundary } from './App.jsx';

async function mountApp(){
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let caught = null;
  await React.act(async () => {
    try { root.render(<App/>); } catch (e) { caught = e; }
  });
  return {
    container, caught,
    html: () => container.innerHTML,
    async unmount(){ await React.act(async () => root.unmount()); container.remove(); },
  };
}

beforeEach(() => { document.body.innerHTML = ''; auth.state = { user: null, loading: true, recovery: false }; });

describe('App screen error boundary scope', () => {
  it('a crash while the loading screen renders shows the fallback, not a dead app', async () => {
    const h = await mountApp();
    expect(h.caught).toBeNull();
    expect(h.html()).toContain('This screen couldn’t load');
    await h.unmount();
  });

  it('a crash on the Splash (logged-out) screen keeps the rest of the shell alive', async () => {
    auth.state = { user: null, loading: false, recovery: false };
    const h = await mountApp();
    expect(h.caught).toBeNull();
    expect(h.html()).toContain('This screen couldn’t load');
    await h.unmount();
  });
});

describe('ScreenErrorBoundary reset', () => {
  function Boom({ explode }){
    if (explode) throw new Error('boom');
    return <p>recovered</p>;
  }

  it('leaves the fallback when the traveler changes tab or stack', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await React.act(async () => {
      root.render(<ScreenErrorBoundary resetKey="map:0:"><Boom explode/></ScreenErrorBoundary>);
    });
    expect(container.textContent).toContain('This screen couldn’t load');

    // Switching to Home changes the key: the same boundary must retry instead
    // of staying locked on the error screen until "Back to home" is clicked.
    await React.act(async () => {
      root.render(<ScreenErrorBoundary resetKey="home:0:"><Boom explode={false}/></ScreenErrorBoundary>);
    });
    expect(container.textContent).toBe('recovered');

    await React.act(async () => root.unmount());
    container.remove();
  });
});

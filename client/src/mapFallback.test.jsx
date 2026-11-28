// @vitest-environment happy-dom
// A missing WebGL2 context must degrade to an in-container fallback with a
// retry button. It must never throw during render and take the whole screen
// (and the bottom nav) down with it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

const libState = vi.hoisted(() => ({ calls: 0, fail: true }));

vi.mock('maplibre-gl', () => {
  class FakeMap {
    constructor(){
      libState.calls += 1;
      // MapLibre only sets `painter` when the WebGL2 context was created.
      this.painter = libState.fail ? null : {};
    }
    on(){}
    off(){}
    remove(){}
    getCenter(){ return { lng: 0, lat: 0 }; }
    getZoom(){ return 0; }
    getBearing(){ return 0; }
    getPitch(){ return 0; }
  }
  const lib = {
    Map: FakeMap,
    getWorkerUrl: () => '/maplibre-gl-worker.mjs',
    setWorkerUrl: () => {},
  };
  // Bundlers sometimes hand back a default-wrapped namespace. The loader must
  // unwrap it instead of calling `getWorkerUrl` on the wrapper.
  return { default: lib };
});

import { Map } from '@/components/ui/map';

class Catch extends React.Component {
  constructor(props){ super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error){ return { error }; }
  render(){
    if (this.state.error) return <p>screen crashed</p>;
    return this.props.children;
  }
}

async function settle(){
  await React.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Map initialization failure', () => {
  beforeEach(() => {
    libState.calls = 0;
    libState.fail = true;
    document.body.innerHTML = '';
  });

  it('shows an in-container fallback with retry instead of crashing the screen', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await React.act(async () => {
      root.render(<Catch><Map/></Catch>);
    });
    await settle();

    expect(container.textContent).not.toContain('screen crashed');
    expect(container.textContent).toMatch(/map unavailable/i);
    const retry = container.querySelector('[data-testid="map-retry"]');
    expect(retry).not.toBeNull();

    // The retry must actually re-attempt the map, not just clear the message.
    libState.fail = false;
    await React.act(async () => {
      retry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    await settle();

    expect(container.textContent).not.toMatch(/map unavailable/i);
    expect(libState.calls).toBeGreaterThanOrEqual(2);

    await React.act(async () => root.unmount());
    container.remove();
  });
});

// The app and the API each ship a copy of the curated festivals (the client for
// offline use, the server for the admin merge). They must not drift: if this
// fails, regenerate server/data/festivals-base.json from client/src/festivals.js.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FESTIVALS } from './festivals.js';

describe('festival data parity', () => {
  it('the server base matches the bundled list', () => {
    const file = fileURLToPath(new URL('../../server/data/festivals-base.json', import.meta.url));
    const server = JSON.parse(readFileSync(file, 'utf8'));
    expect(server).toEqual(FESTIVALS);
  });
});
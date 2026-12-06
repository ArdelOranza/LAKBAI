import { describe, it, expect } from 'vitest';
import { askPrompt } from './askPrompt.js';

describe('askPrompt', () => {
  it('names the place and its town, pinning the province', () => {
    expect(askPrompt({ name: 'Villasis Plaza', town: 'Villasis' }))
      .toBe('Tell me about Villasis Plaza in Villasis, Pangasinan. What should I know before I visit?');
  });

  it('does not repeat Pangasinan when the town already carries it', () => {
    expect(askPrompt({ name: 'Villasis Plaza', town: 'Villasis, Pangasinan' }))
      .toBe('Tell me about Villasis Plaza in Villasis, Pangasinan. What should I know before I visit?');
  });

  it('drops the location when the town is missing', () => {
    expect(askPrompt({ name: 'Bolinao Falls' }))
      .toBe('Tell me about Bolinao Falls. What should I know before I visit?');
  });

  it('falls back to "this place" when the spot has no name', () => {
    expect(askPrompt({})).toBe('Tell me about this place. What should I know before I visit?');
  });
});

import { describe, expect, it } from 'vitest';
import { msgGlyph, timeLeftShare } from './inboxVisual';

describe('msgGlyph', () => {
  it('a topic wins over the category', () => {
    expect(msgGlyph({ cat: 'crew', topic: 'crewHours' })).toBe('hours');
    expect(msgGlyph({ cat: 'crew', problem: { kind: 'crewHours' } as never })).toBe('hours');
    expect(msgGlyph({ cat: 'tech', topic: 'market' })).toBe('market');
    expect(msgGlyph({ cat: 'commercial', topic: 'network' })).toBe('route');
  });
  it('else the category', () => {
    expect(msgGlyph({ cat: 'finance' })).toBe('finance');
    expect(msgGlyph({ cat: 'ops' })).toBe('ops');
  });
});

describe('timeLeftShare', () => {
  it('runs from 1 to 0 over the decision', () => {
    expect(timeLeftShare(0, 0, 100)).toBe(1);
    expect(timeLeftShare(75, 0, 100)).toBe(0.25);
    expect(timeLeftShare(200, 0, 100)).toBe(0);
    expect(timeLeftShare(5, 10, 10)).toBe(0);
  });
});

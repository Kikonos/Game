import { describe, expect, it } from 'vitest';
import { msgGlyph } from './inboxVisual';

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

import { describe, expect, it } from 'vitest';
import { factParts } from '../../components/Visual27';
import { goalOrder } from './companyVisual';

describe('goalOrder', () => {
  it('open goals by progress (ties keep their order), then the goals done, latest first', () => {
    const t = (id: string, progress: number, done: number | null = null) => ({ id, title: id, desc: '', progress, done });
    const r = goalOrder([t('a', 0), t('b', 1, 10), t('c', 0.4), t('d', 0), t('e', 1, 30)]);
    expect(r.open.map((x) => x.id)).toEqual(['c', 'a', 'd']);
    expect(r.done.map((x) => x.id)).toEqual(['e', 'b']);
  });
});

describe('factParts', () => {
  it('a lead before the colon and one part per dot', () => {
    expect(factParts('At High: AOGs −55 % · delays −50 % · ≈ +$77K/month')).toEqual({ lead: 'At High', parts: ['AOGs −55 %', 'delays −50 %', '≈ +$77K/month'] });
    expect(factParts('Morale target −3 · ≈ −$9.7K/month vs market')).toEqual({ lead: null, parts: ['Morale target −3', '≈ −$9.7K/month vs market'] });
    expect(factParts('')).toEqual({ lead: null, parts: [] });
  });
});

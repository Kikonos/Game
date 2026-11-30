// v0.26 the player (Crew › Planning, after "Hire to complete"): "a conversion class notification in the right lower
// corner keeps popping up and glitching out ... why would that show as a conversion class, these are all fresh
// hires?". Nothing was booked: the Planning screen's class-plan warm-up books its trial classes on a copy of the game,
// and each trial's "Conversion … booked" note chimed and toasted, again every game day. A copy never toasts now.

import { describe, expect, it } from 'vitest';
import { takeCueEvents } from '../core/cues';
import { pushDecision, pushMessage } from '../core/messages';
import { pushStack } from '../../ui/toastLogic';
import { newGame } from '../contracts/testkit';
import { previewCopy } from '.';

describe('previews never toast (v0.26)', () => {
  it('a message or decision on a preview copy raises no cue; on the game it does', () => {
    const g = newGame(3);
    takeCueEvents();
    const h = previewCopy(g);
    pushMessage(h, { tone: 'info', cat: 'crew', title: 'Conversion B737 booked: 1 class', body: 'Cabin B737-C1 (8).' });
    pushDecision(h, { kind: 'generic', title: 'Trial', body: 'x', options: [], defaultOption: '', expires: g.now + 60 } as never);
    expect(takeCueEvents()).toEqual([]);
    // A copy of a copy too.
    pushMessage(previewCopy(h), { tone: 'info', cat: 'crew', title: 'Again', body: '' });
    expect(takeCueEvents()).toEqual([]);
    pushMessage(g, { tone: 'info', cat: 'crew', title: 'Conversion B737 booked: 1 class', body: 'Cabin B737-C1 (8).' });
    expect(takeCueEvents().map((e) => e.title)).toEqual(['Conversion B737 booked: 1 class']);
  });

  it('the same news twice is one toast on screen', () => {
    const a = { id: 1, title: 'Conversion B737 booked: 1 class', body: 'Cabin B737-C1 (8) 10 Aug – 17 Aug' };
    const b = { id: 2, title: 'Other', body: '' };
    const c = { id: 3, title: 'Conversion B737 booked: 1 class', body: 'Cabin B737-C1 (8) 10 Aug – 17 Aug' };
    expect(pushStack([a, b], c).map((x) => x.id)).toEqual([2, 3]);
    const d = { id: 4, title: 'Conversion B737 booked: 1 class', body: 'Cabin B737-C1 (8) 24 Jul – 31 Jul' };
    expect(pushStack([a, b], d).map((x) => x.id)).toEqual([1, 2, 4]);
  });
});

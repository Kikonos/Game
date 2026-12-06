// v0.9.1 (§S.6): chimes always mean something. v0.27.7 no pop-ups in a game: every cue lands in the Ops log with its
// note, and a batch makes at most one sound, by the sound diet. Outside a game (the title screen) the few notices
// still come and go as before.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CUES, cue, takeCueEvents } from '../engine/core/cues';
import { fixtureGame } from '../engine/crew/fixtures';
import { addToLog, DEFAULT_DIET, dietFrom, dietPick, GAP_MS, LOG_MAX, soundKindOf, type LogEntry } from './opsLog';
import { sound } from './sound';
import { settingsFrom, store, TOAST_MS } from './store';
import { pushStack, resumeAfterPause, shownToasts, toastMs, toastsFreeze, withoutClosedOffers, withoutOpenSubject } from './toastLogic';

describe('v0.27.7 every cue lands in the Ops log, never a pop-up', () => {
  beforeAll(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    store.loadGame(fixtureGame(5));
    store.modal = null;
  });
  afterAll(() => {
    store.quitToTitle();
    vi.unstubAllGlobals();
  });

  it('each cue kind logs a line naming it; no toast shows', () => {
    takeCueEvents();
    const spy = vi.spyOn(sound, 'play').mockImplementation(() => {});
    for (const c of CUES) {
      if (c === 'offerCall' || c === 'counterReply' || c === 'routeStudy' || c === 'routeLaunched' || c === 'delivered' || c === 'flightDep' || c === 'flightArr') continue;
      cue(c, { title: `What it is: ${c}`, tone: 'info' });
      store.emit();
      expect(store.log[0]?.title, c).toBe(`What it is: ${c}`);
      expect(store.toasts, c).toEqual([]);
    }
    spy.mockRestore();
  });

  it('a batch of events makes one sound at most: its most urgent kind', () => {
    takeCueEvents();
    const played: string[] = [];
    const spy = vi.spyOn(sound, 'play').mockImplementation((id) => void played.push(id));
    (store as unknown as { dietLast: object }).dietLast = {};
    cue('paymentIn', { title: 'Ryanair paid' });
    cue('offerNew', { title: 'New offer: Summer peak' });
    cue('crewShortage', { title: 'Crew short: JQ5120' });
    cue('delayPenalty', { title: 'Delay penalty' });
    store.emit();
    expect(played).toEqual([DEFAULT_DIET.kinds.needs]);
    spy.mockRestore();
  });

  it('a cue without a title is dropped: no line, no sound', () => {
    takeCueEvents();
    const spy = vi.spyOn(sound, 'play').mockImplementation(() => {});
    const n = store.log.length;
    cue('aog', { title: '' });
    cue('offerNew', { title: '   ' });
    store.emit();
    expect(store.log.length).toBe(n);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('departures and landings stay out of the log (silent by default)', () => {
    takeCueEvents();
    const spy = vi.spyOn(sound, 'play').mockImplementation(() => {});
    const before = store.log.length;
    cue('flightDep', { title: 'TP1 departed Lisbon', ref: { kind: 'flight', id: 'x' } });
    cue('flightArr', { title: 'TP1 landed in Porto', ref: { kind: 'flight', id: 'x' } });
    store.emit();
    expect(store.log.length).toBe(before);
    expect(store.log.some((e) => /TP1/.test(e.title))).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('a toast in a game is a log line (the board shows it), with its tone', () => {
    store.toast('bad', 'Not possible', 'The aircraft is in a check.');
    expect(store.toasts).toEqual([]);
    expect(store.log[0]).toMatchObject({ title: 'Not possible', tone: 'bad', body: 'The aircraft is in a check.' });
  });

  it('the phone call still opens its card and stops the clock; the ring is the card’s', async () => {
    const { offer } = await import('../engine/contracts/testkit');
    const g = store.game!;
    const o = offer(g, 'aogCover', { start: g.now + 24 * 60 });
    takeCueEvents();
    const spy = vi.spyOn(sound, 'play').mockImplementation(() => {});
    store.paused = false;
    store.modal = null;
    cue('offerCall', { title: `Phone call: ${o.title}`, ref: { kind: 'offer', id: o.id } });
    store.emit();
    expect(store.modal).toEqual({ kind: 'offerCall', offerId: o.id });
    expect(store.paused).toBe(true);
    expect(store.log[0].title).toBe(`Phone call: ${o.title}`);
    expect(spy).not.toHaveBeenCalled();
    store.closeModal();
    spy.mockRestore();
  });
});

describe('v0.27.7 the sound diet', () => {
  const d = DEFAULT_DIET;
  it('urgent ones always sound, at 4× and right after another, 20 s apart at most', () => {
    expect(dietPick(['needs'], d, {}, 0, true)).toEqual({ kind: 'needs', id: d.kinds.needs });
    expect(dietPick(['needs'], d, { needs: 0 }, 5_000, false)).toBeNull();
    expect(dietPick(['needs'], d, { needs: 0 }, 21_000, true)?.kind).toBe('needs');
  });

  it('the rest: silent at 4×, the same kind waits 2 minutes, small news and flights silent', () => {
    expect(dietPick(['problem'], d, {}, 0, true)).toBeNull();
    expect(dietPick(['problem'], d, {}, 0, false)).toEqual({ kind: 'problem', id: 'hi2' });
    expect(dietPick(['problem'], d, { problem: 0 }, GAP_MS - 1, false)).toBeNull();
    expect(dietPick(['problem'], d, { problem: 0 }, GAP_MS + 1, false)?.id).toBe('hi2');
    expect(dietPick(['small', 'flights'], d, {}, 0, false)).toBeNull();
    expect(dietPick(['good', 'offer'], d, {}, 0, false)?.kind).toBe('offer');
    // Rules off: every time, any speed.
    const loose = { ...d, gap: false, quiet4x: false };
    expect(dietPick(['problem'], loose, { problem: 0 }, 10, true)?.kind).toBe('problem');
  });

  it('every cue has a kind; the urgent ones are the crew alarms and emergencies', () => {
    for (const c of CUES) expect(['needs', 'problem', 'offer', 'good', 'small', 'flights']).toContain(soundKindOf(c));
    expect(soundKindOf('crewShortage')).toBe('needs');
    expect(soundKindOf('cashNegative')).toBe('needs');
    expect(soundKindOf('paymentIn')).toBe('small');
    expect(soundKindOf('flightArr')).toBe('flights');
  });

  it('old settings get the default diet; Needs you can never be silent', () => {
    expect(settingsFrom({}).diet).toEqual(DEFAULT_DIET);
    expect(settingsFrom({}).opsLogOpen).toBe(false);
    expect(dietFrom({ kinds: { ...d.kinds, needs: 'off', small: 'lo' } }).kinds).toMatchObject({ needs: d.kinds.needs, small: 'lo' });
    expect(dietFrom({ kinds: { ...d.kinds, problem: 'boing' as never } }).kinds.problem).toBe(d.kinds.problem);
  });
});

describe('v0.27.7 the log', () => {
  const line = (id: number, title: string, at: number): LogEntry => ({ id, tone: 'warn', cat: 'flights', title, at, n: 1 });
  it('the same news again soon is one line (×N, moved to the top); the log keeps LOG_MAX lines', () => {
    let log: LogEntry[] = [];
    log = addToLog(log, line(1, 'Delay at LIS', 0));
    log = addToLog(log, line(2, 'Other news', 10));
    log = addToLog(log, line(3, 'Delay at LIS', 20));
    expect(log.map((x) => `${x.title}×${x.n}`)).toEqual(['Delay at LIS×2', 'Other news×1']);
    expect(log[0].at).toBe(20);
    // Hours later it is news again.
    log = addToLog(log, line(4, 'Delay at LIS', 600));
    expect(log.map((x) => x.n)).toEqual([1, 2, 1]);
    for (let i = 0; i < LOG_MAX + 10; i++) log = addToLog(log, line(10 + i, `T${i}`, 1000 + i * 200));
    expect(log.length).toBe(LOG_MAX);
  });
});

describe('outside a game (the title screen) notices still come and go', () => {
  it('stay a while (news 8 s), and a tap dismisses one at once', () => {
    vi.useFakeTimers();
    store.toasts = [];
    store.toast('info', 'One');
    store.toast('info', 'Two');
    const [a] = store.toasts;
    store.dismissToast(a.id);
    expect(store.toasts.find((t) => t.id === a.id)?.leaving).toBe(true);
    vi.advanceTimersByTime(300);
    expect(store.toasts.map((t) => t.title)).toEqual(['Two']);
    vi.advanceTimersByTime(TOAST_MS - 400);
    expect(store.toasts.map((t) => t.title)).toEqual(['Two']);
    vi.advanceTimersByTime(200);
    expect(store.toasts.find((t) => t.title === 'Two')?.leaving).toBe(true);
    vi.useRealTimers();
  });

  it('timing by tone, the stack and a short screen', () => {
    expect(toastMs('info')).toBe(8000);
    expect(toastMs('warn')).toBe(15000);
    expect(toastMs('bad', true)).toBeNull();
    expect(pushStack([{ id: 1, sticky: true }, { id: 2 }, { id: 3 }], { id: 4 }).map((x) => x.id)).toEqual([1, 3, 4]);
    expect(shownToasts([{ id: 1, sticky: true }, { id: 2 }, { id: 3 }], 2).map((x) => x.id)).toEqual([1, 3]);
    expect(toastsFreeze(false, true, false)).toBe(false);
    expect(resumeAfterPause(200)).toBe(1000);
  });

  it('what a dialog shows and closed offers stay out', () => {
    const list = [
      { id: 1, title: 'Decision: CS-TQM swap' },
      { id: 3, title: 'New offer: Hajj airlift', ref: { kind: 'offer' as const, id: 'o9' } },
    ];
    expect(withoutOpenSubject(list, { title: 'CS-TQM swap' }).map((t) => t.id)).toEqual([3]);
    expect(withoutClosedOffers(list, () => false).map((t) => t.id)).toEqual([1]);
  });
});

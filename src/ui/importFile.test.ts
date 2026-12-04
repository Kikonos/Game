// v0.27.2 Import takes a save, a zipped save, and a bug report export (zip or older .json: its current save), and the
// one-time reset puts reports marked Sent by exports too big to send back to New.

import { describe, expect, it } from 'vitest';
import { CURRENT } from '../data/whatsNew';
import { fixture } from '../engine/fixtures/compatKit';
import { deserialize, serialize } from '../engine/save';
import { BUGS_FORMAT, cleanReportsOnOpen, exportSelection, memoryStore, type BugReport } from './bugReports';
import { saveTextOf } from './importFile';
import { zipText } from './zip';

const enc = (t: string) => new TextEncoder().encode(t);
const g = deserialize(fixture('v022-cve166'));
const save = serialize(g, 'export');

describe('v0.27.2 Import takes every file the game writes', () => {
  it('a plain save, a zipped save', async () => {
    expect(await saveTextOf(enc(save))).toBe(save);
    expect(await saveTextOf(await zipText('chevron.blockhours.json', save))).toBe(save);
    expect(deserialize(await saveTextOf(await zipText('x.json', save))).company.name).toBe(g.company.name);
  });

  it('a bug report export, zipped or plain: its current save; one without a save says so', async () => {
    const file = JSON.stringify({ format: BUGS_FORMAT, version: 1, app: CURRENT.version, exportedAt: '', company: 'Chevron', currentSave: save, reports: [] });
    expect(await saveTextOf(enc(file))).toBe(save);
    expect(await saveTextOf(await zipText('b.blockhours-bugs.json', file))).toBe(save);
    const none = JSON.stringify({ format: BUGS_FORMAT, version: 1, app: CURRENT.version, exportedAt: '', company: null, currentSave: null, reports: [] });
    await expect(saveTextOf(enc(none))).rejects.toThrow(/no save/);
  });
});

describe('v0.27.2 reports marked Sent by an export that never arrived go out again', () => {
  const rep = (id: string, extra: Partial<BugReport> = {}): BugReport => ({
    id, createdAt: 1, title: id, what: 'x', expected: '', size: 0, snapshot: '',
    context: { version: CURRENT.version, company: 'X', gameTime: '', gameTimeLocal: '', screen: { tab: 'map' }, inbox: [], settings: {}, device: { viewport: '1×1', dpr: 1, ua: '' } } as never,
    ...extra,
  });
  it('once: Sent back to New (a fixed one still goes); without the flag nothing changes', async () => {
    const store = memoryStore();
    await store.put(rep('a', { status: 'sent', sentAt: 5 }));
    await store.put(rep('b'));
    await store.put(rep('bmx0qtc99j5b6', { status: 'sent', sentAt: 5 }));
    const res = await cleanReportsOnOpen(store, CURRENT.version, 10, true);
    expect(res.resent).toBe(2);
    const list = await store.list();
    expect(list.map((r) => r.id).sort()).toEqual(['a', 'b']);
    expect(exportSelection(list, false).take.map((r) => r.id).sort()).toEqual(['a', 'b']);
    const s2 = memoryStore();
    await s2.put(rep('a', { status: 'sent', sentAt: 5 }));
    expect((await cleanReportsOnOpen(s2, CURRENT.version, 10)).resent).toBe(0);
    expect((await s2.list())[0].status).toBe('sent');
  });
});

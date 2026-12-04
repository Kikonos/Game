// v0.26 the crew alarms of a Bug reports export, replayed on this version: for every crew-alarm record, its snapshot is
// loaded the way the game loads it (this version's load repairs run), the alarm's marks are cleared and the hourly check
// runs again: is the alarm still raised? Then the game plays on with no player move until the flight leaves: does the
// roster crew it by itself (a day off bought back from 72 h, a re-plan), or does it leave short, late or not at all?
//
//   npx tsx scripts/alarmjudge.ts <file.blockhours-bugs.json> [--json=out.json] [--only=NN,NN]

import { writeFileSync } from 'node:fs';
import { readBugsText } from './bugFile';
import { fmtDateTime } from '../src/engine/core/time';
import type { GameState } from '../src/engine/core/types';
import { flightCrewStatus } from '../src/engine/crew';
import { crewShortCard, escalateShortages } from '../src/engine/crew/control';
import { takeCrewAlarmRecords } from '../src/engine/crew/selfCheck';
import { deserialize } from '../src/engine/save';
import { advanceTo } from '../src/engine/sim';
import { isCrewAlarm, parseBugsFile, snapshotTextFor } from '../src/ui/bugReports';

interface Row { n: number; id: string; title: string; flight: string; loadShort: boolean; raised: string; outcome: string; buyBacks: number; alarmsAfter: number; why?: string }

const bad = (g: GameState, id: string) => {
  const lv = flightCrewStatus(g, id, { live: false }).level;
  return lv === 'missing' || lv === 'illegal';
};

function judge(text: string, flightId: string, kind: string): Omit<Row, 'n' | 'id' | 'title' | 'flight'> {
  const g = deserialize(text);
  const f = g.flights[flightId];
  if (!f) return { loadShort: false, raised: 'flight gone', outcome: '-', buyBacks: 0, alarmsAfter: 0 };
  if (f.status !== 'scheduled') return { loadShort: false, raised: f.status, outcome: f.status, buyBacks: 0, alarmsAfter: 0 };
  const loadShort = bad(g, flightId);
  // The marks cleared on the alarm's trip, so the ladder reads it afresh.
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  for (const did of p?.dutyIds ?? (d ? [d.id] : [])) {
    const x = g.duties[did];
    if (!x) continue;
    delete x.earlyRead;
    for (const id of x.flightIds) {
      const y = g.flights[id];
      if (y && y.status === 'scheduled') {
        delete y.crewEarly;
        delete y.crewAlert;
        delete y.crewWarned;
      }
    }
  }
  if (!f.dutyId) {
    delete f.crewEarly;
    delete f.crewAlert;
  }
  takeCrewAlarmRecords(g);
  const why = bad(g, flightId) ? crewShortCard(g, flightId)?.why ?? '' : '';
  escalateShortages(g, { reroster: true });
  const recs = takeCrewAlarmRecords(g);
  const mine = (r: { flightId: string }) => {
    const y = g.flights[r.flightId];
    return r.flightId === flightId || (!!y && !!f.dutyId && !!y.dutyId && g.duties[y.dutyId]?.pairingId === g.duties[f.dutyId]?.pairingId);
  };
  const hit = recs.find(mine);
  const raised = hit ? `raised (${hit.kind})` : bad(g, flightId) ? `short, not raised${kind === 'early' ? '' : ''}` : 'crewed by the check';
  // Play on to the departure, no player move.
  const bb0 = Object.values(g.crew).reduce((s, c) => s + (c.boughtOff?.length ?? 0), 0);
  let alarmsAfter = 0;
  const end = f.std + 48 * 60;
  let outcome = '';
  while (g.now < end) {
    advanceTo(g, Math.min(end, g.now + 60), new Set());
    if (g.selfCheck) g.selfCheck.pending = [];
    alarmsAfter += takeCrewAlarmRecords(g).filter(mine).length;
    // (A route's legs are planned again now and then under new ids: the same number, the same day.)
    const y = g.flights[flightId] ?? Object.values(g.flights).find((z) => z.no === f.no && z.from === f.from && z.kind !== 'deadhead' && Math.abs(z.std - f.std) < 12 * 60);
    if (!y) {
      outcome = 'flight gone';
      break;
    }
    if (y.status === 'cancelled') {
      outcome = 'cancelled';
      break;
    }
    if (y.status !== 'scheduled') {
      const late = (y.atd ?? y.std + y.delay) - y.std;
      outcome = `flew${late >= 15 ? ` ${Math.round(late / 6) / 10} h late` : ' on time'}`;
      break;
    }
  }
  if (!outcome) outcome = `still on the ground (${bad(g, flightId) ? 'short' : 'crewed'})`;
  const bb = Object.values(g.crew).reduce((s, c) => s + (c.boughtOff?.length ?? 0), 0) - bb0;
  return { loadShort, raised, outcome, buyBacks: bb, alarmsAfter, why };
}

function main(): void {
  const [file] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const jsonOut = process.argv.find((a) => a.startsWith('--json='))?.slice(7);
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',').map(Number);
  const data = parseBugsFile(readBugsText(file));
  const texts = new Map<string, string>();
  const rows: Row[] = [];
  data.reports.forEach((r, n) => {
    if (!isCrewAlarm(r) || !r.alarm) return;
    if (only && !only.includes(n)) return;
    const a = r.alarm;
    let text = '';
    try {
      text = snapshotTextFor(r, data.reports, texts);
    } catch {
      /* none */
    }
    const base = { n, id: r.id, title: a.title, flight: `${a.no} ${a.leg}` };
    if (!text) {
      rows.push({ ...base, loadShort: false, raised: 'no snapshot', outcome: '-', buyBacks: 0, alarmsAfter: 0 });
      return;
    }
    try {
      rows.push({ ...base, ...judge(text, a.flightId, a.kind) });
    } catch (e) {
      rows.push({ ...base, loadShort: false, raised: `error: ${(e as Error).message}`, outcome: '-', buyBacks: 0, alarmsAfter: 0 });
    }
    const x = rows[rows.length - 1];
    console.log(`${String(n).padStart(2)} ${fmtDateTime(a.t).padEnd(18)} ${x.flight.padEnd(34)} load:${x.loadShort ? 'short' : 'ok   '} ${x.raised.padEnd(22)} -> ${x.outcome}${x.buyBacks ? ` · ${x.buyBacks} day(s) bought back` : ''}${x.alarmsAfter ? ` · ${x.alarmsAfter} alarm(s) after` : ''}${process.argv.includes('--why') && x.why ? `\n     why: ${x.why}` : ''}`);
  });
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
}

main();

// v0.26 route edit sheet probe: calibration, forecast, hints and the confirm's dry run on a save (`npx tsx scripts/editprobe.ts <save> [routeId]`).
import { readFileSync } from 'fs';
import { deserialize } from '../src/engine/save';
import { editCalibration, editDraft, editHints, forecastRouteEdit, quoteRouteEdit } from '../src/engine/network';

const g = deserialize(readFileSync(process.argv[2], 'utf8'));
const id = process.argv[3] ?? Object.values(g.network?.routes ?? {}).find((r) => r.status === 'operating')?.id ?? '';
const d = editDraft(g, id);
if (!d) { console.log("not editable", id); process.exit(0); }
let t = performance.now();
const cal = editCalibration(g, id);
console.log('cal', JSON.stringify(cal), `${(performance.now() - t).toFixed(1)} ms`);
t = performance.now();
const f = forecastRouteEdit(g, id, d, cal)!;
console.log('forecast', `${(performance.now() - t).toFixed(1)} ms`, JSON.stringify({ ...f.now, months: f.now.months.join(' ') }));
t = performance.now();
const hints = editHints(g, id, d, cal);
console.log('hints', `${(performance.now() - t).toFixed(1)} ms`);
for (const h of hints) console.log('  ', h.label, h.gain, h.lf.toFixed(2));
const d2 = { ...d, series: [{ ...d.series[0], out: d.series[0].out + 60 }], fares: 'high' as const };
t = performance.now();
console.log('quote +1h, high', JSON.stringify(quoteRouteEdit(g, id, d2)), `${(performance.now() - t).toFixed(1)} ms`);
const d3 = { ...d, series: [{ ...d.series[0], days: d.series[0].days & ~6 }] };
t = performance.now();
console.log('quote drop tue/wed', JSON.stringify(quoteRouteEdit(g, id, d3)), `${(performance.now() - t).toFixed(1)} ms`);
const f3 = forecastRouteEdit(g, id, d3, cal)!;
console.log('after drop', f3.after.result, 'now', f3.now.result, 'lf', f3.now.lf.toFixed(2), f3.after.lf.toFixed(2), 'ac', f3.now.acShare.toFixed(2), f3.after.acShare.toFixed(2));

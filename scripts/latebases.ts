// v0.27.3 lists crew bases that start after their own programme's flights (the Jetstar error) in saves and fixtures.
//   npx tsx scripts/latebases.ts <save.json | fixture.lz.txt> ...
import { readFileSync } from 'fs';
import LZString from 'lz-string';
import { deserialize } from '../src/engine/save';
import { fmtDateTime as F } from '../src/engine/core/time';
import { lateDeployments } from '../src/engine/crew/depRefund';
const files = process.argv.slice(2);
for (const f of files) {
  try {
    const txt = f.endsWith('.lz.txt') ? LZString.decompressFromBase64(readFileSync(f, 'utf8').trim())! : readFileSync(f, 'utf8');
    const g = deserialize(txt);
    const late = lateDeployments(g);
    const bases = Object.values(g.deployments).length;
    console.log(late.length ? 'LATE' : 'ok  ', f.split('/').pop(), F(g.now), `${bases} bases`, late.map(({ dep, c, nos }) => `${c.title} @${dep.base} start ${F(dep.start)} contract ${F(c.start)} flights before: ${nos.size}`).join(' | '));
  } catch (e) { console.log('ERR ', f.split('/').pop(), String(e).slice(0, 80)); }
}

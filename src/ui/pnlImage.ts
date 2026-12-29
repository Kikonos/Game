// v0.30.9 the month's P&L as a picture to share: a 1080 x 1080 card drawn on a canvas (company, month, revenue, costs,
// profit, the biggest lines as bars, block hours and cash). Shared through the share sheet where there is one
// (iPad, iPhone), else downloaded as a PNG.

import { statementTotals } from '../engine/core/ledger';
import type { GameState, LedgerCat, MonthStatement } from '../engine/core/types';
import { fmtMonth } from '../engine/core/time';
import { money } from './format';
import { LEDGER_LABEL } from './screens/screenLogic';

/** The lines worth a bar: the six biggest by size, revenue first. Pure. */
export function pnlBars(lines: Partial<Record<LedgerCat, number>>, n = 6): { cat: LedgerCat; label: string; v: number }[] {
  return (Object.entries(lines) as [LedgerCat, number | undefined][])
    .filter(([, v]) => !!v)
    .map(([cat, v]) => ({ cat, label: LEDGER_LABEL[cat] ?? cat, v: v as number }))
    .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
    .slice(0, n)
    .sort((a, b) => b.v - a.v);
}

export function drawPnl(g: GameState, st: MonthStatement): HTMLCanvasElement {
  const W = 1080;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = W;
  const x = cv.getContext('2d')!;
  const t = statementTotals(st.lines);
  const font = (w: number, px: number) => `${w} ${px}px Inter, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const good = '#34d399';
  const bad = '#f87171';
  // Ground and the livery stripe.
  const bg = x.createLinearGradient(0, 0, 0, W);
  bg.addColorStop(0, '#0f1626');
  bg.addColorStop(1, '#0a0f1a');
  x.fillStyle = bg;
  x.fillRect(0, 0, W, W);
  x.fillStyle = g.company.livery.secondary || '#22d3ee';
  x.fillRect(0, 0, W, 14);
  x.fillStyle = '#e6edf7';
  x.font = font(700, 56);
  x.fillText(g.company.name, 72, 130);
  x.fillStyle = '#8ea0b8';
  x.font = font(500, 34);
  x.fillText(`${fmtMonth(st.month)} · profit and loss`, 72, 182);
  // The three numbers.
  const tiles: [string, number, string][] = [['Revenue', t.revenue, '#e6edf7'], ['Costs', t.costs, '#e6edf7'], ['Profit', t.profit, t.profit >= 0 ? good : bad]];
  tiles.forEach(([label, v, col], i) => {
    const tx = 72 + i * 320;
    x.fillStyle = 'rgba(255,255,255,0.05)';
    roundRect(x, tx, 230, 296, 150, 20);
    x.fill();
    x.fillStyle = '#8ea0b8';
    x.font = font(500, 26);
    x.fillText(label, tx + 24, 276);
    x.fillStyle = col;
    x.font = font(700, 52);
    x.fillText(money(v), tx + 24, 345);
  });
  // The biggest lines as bars from a centre line.
  const bars = pnlBars(st.lines);
  const top = Math.max(1, ...bars.map((b) => Math.abs(b.v)));
  const mid = 640;
  bars.forEach((b, i) => {
    const y = 440 + i * 76;
    x.fillStyle = '#c3cede';
    x.font = font(500, 26);
    x.fillText(b.label, 72, y + 30);
    const w = (Math.abs(b.v) / top) * 300;
    x.fillStyle = b.v >= 0 ? good : bad;
    roundRect(x, b.v >= 0 ? mid : mid - w, y + 6, Math.max(4, w), 32, 8);
    x.fill();
    x.fillStyle = '#e6edf7';
    x.font = font(600, 24);
    x.textAlign = b.v >= 0 ? 'left' : 'right';
    x.fillText(money(b.v), b.v >= 0 ? mid + w + 12 : mid - w - 12, y + 31);
    x.textAlign = 'left';
  });
  x.strokeStyle = 'rgba(255,255,255,0.2)';
  x.beginPath();
  x.moveTo(mid, 430);
  x.lineTo(mid, 440 + Math.max(1, bars.length) * 76 - 20);
  x.stroke();
  // The footer: block hours and cash.
  x.fillStyle = '#8ea0b8';
  x.font = font(500, 28);
  x.fillText(`${Math.round(st.bh).toLocaleString('en-GB')} block hours · cash ${money(st.cashEnd)}`, 72, 990);
  x.textAlign = 'right';
  x.fillStyle = '#5b6b82';
  x.fillText('BLOCK HOURS', W - 72, 990);
  x.textAlign = 'left';
  return cv;
}

function roundRect(x: CanvasRenderingContext2D, l: number, t: number, w: number, h: number, r: number) {
  x.beginPath();
  x.moveTo(l + r, t);
  x.arcTo(l + w, t, l + w, t + h, r);
  x.arcTo(l + w, t + h, l, t + h, r);
  x.arcTo(l, t + h, l, t, r);
  x.arcTo(l, t, l + w, t, r);
  x.closePath();
}

/** Draws the card and shares it (share sheet) or downloads it. Resolves to what happened. */
export async function sharePnl(g: GameState, st: MonthStatement): Promise<'shared' | 'saved' | 'failed'> {
  const cv = drawPnl(g, st);
  const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, 'image/png'));
  if (!blob) return 'failed';
  const name = `${g.company.name.replace(/\W+/g, '-').toLowerCase()}-${fmtMonth(st.month).replace(/\s+/g, '-').toLowerCase()}-pnl.png`;
  const file = new File([blob], name, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: `${g.company.name} ${fmtMonth(st.month)}` });
      return 'shared';
    } catch {
      // Cancelled: fall through to a download only if the sheet failed outright.
      return 'failed';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return 'saved';
}

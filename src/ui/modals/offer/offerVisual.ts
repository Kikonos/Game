// v0.27 (visuals over text) the offer dialog's small pictures, pure: the cancellation scale as steps, a check's short
// chip text, the money split of an aircraft (costs and margin of the revenue).

/** [days before, share] tiers → one step each: '60+ d' 15 %, …, '<14 d' 100 %. */
export function cancelSteps(scale: [number, number][]): { label: string; pct: number }[] {
  return scale.map(([d, f], i) => ({
    label: d > 0 ? `${d}+ d` : i > 0 ? `<${scale[i - 1][0]} d` : 'Any time',
    pct: Math.round(f * 100),
  }));
}

/** A passed check's chip: the label without its bracket (the full label goes in the chip's title). */
export function chipText(label: string): string {
  const s = label.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return s || label;
}

/** Revenue split into costs and margin (shares 0..1 of the larger of revenue and costs). */
export function moneySplit(revenue: number, costs: number): { cost: number; margin: number; loss: number } {
  const top = Math.max(revenue, costs, 1);
  const margin = Math.max(0, revenue - costs);
  const loss = Math.max(0, costs - revenue);
  return { cost: Math.min(costs, revenue) / top, margin: margin / top, loss: loss / top };
}

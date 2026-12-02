// v0.27 (visuals over text) Company › Goals as ring tiles: the open goals first, furthest along first, then the goals
// done, latest first. Pure.

export interface GoalTile { id: string; title: string; desc: string; done: number | null; progress: number }

export function goalOrder(tiles: GoalTile[]): { open: GoalTile[]; done: GoalTile[] } {
  const open = tiles.filter((t) => t.done === null).map((t, i) => ({ t, i })).sort((a, b) => b.t.progress - a.t.progress || a.i - b.i).map((x) => x.t);
  const done = tiles.filter((t) => t.done !== null).sort((a, b) => b.done! - a.done!);
  return { open, done };
}

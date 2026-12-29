// v0.30.9 the favourites bar: pinned screens, contracts and aircraft above the screen, one tap each. Pin with the
// star on a contract, an aircraft or here (this screen). Practice mode shows its chip here too.

import { GraduationCap, Plus, Star, X } from 'lucide-react';
import { NAV } from './nav';
import { store, useStore, type Fav, type Tab } from '../store';

export const isPinned = (favs: Fav[], kind: Fav['kind'], id: string) => favs.some((f) => f.kind === kind && f.id === id);

/** Pins or unpins one item (12 at most, newest last). */
export function togglePin(fav: Fav): void {
  const favs = store.settings.favs;
  store.setSettings({ favs: isPinned(favs, fav.kind, fav.id) ? favs.filter((f) => !(f.kind === fav.kind && f.id === fav.id)) : [...favs, fav].slice(-12) });
}

/** A star that pins or unpins an item. */
export function PinButton({ fav, className }: { fav: Fav; className?: string }) {
  const s = useStore();
  const on = isPinned(s.settings.favs, fav.kind, fav.id);
  return (
    <button className={`btn btn-ghost btn-icon pin-btn ${on ? 'on' : ''} ${className ?? ''}`} onClick={() => togglePin(fav)} aria-pressed={on} aria-label={on ? `Unpin ${fav.label}` : `Pin ${fav.label}`} title={on ? 'Unpin' : 'Pin to the bar'}>
      <Star />
    </button>
  );
}

function open(f: Fav): void {
  if (f.kind === 'tab') store.navigate(f.id as Tab);
  else if (f.kind === 'contract') store.openModal({ kind: 'contract', contractId: f.id });
  else if (f.kind === 'aircraft') store.navigate('fleet', { sel: { kind: 'aircraft', id: f.id } });
  else if (f.kind === 'route') store.openModal({ kind: 'route', routeId: f.id });
}

export function FavBar() {
  const s = useStore();
  const favs = s.settings.favs;
  const g = s.game;
  if (!g || (!favs.length && !s.settings.practice)) return null;
  const tab = s.nav.tab;
  const here = NAV.find((n) => n.tab === tab);
  const live = favs.filter((f) => f.kind === 'tab' || (f.kind === 'contract' ? !!g.contracts[f.id] : f.kind === 'aircraft' ? !!g.fleet[f.id] : true));
  return (
    <div className="fav-bar" role="toolbar" aria-label="Pinned">
      {s.settings.practice && <button className="fav-chip practice" onClick={() => store.openModal({ kind: 'settings' })} title="Practice mode: every event pauses"><GraduationCap />Practice</button>}
      {live.map((f) => (
        <span key={f.kind + f.id} className={`fav-chip ${f.kind === 'tab' && f.id === tab ? 'on' : ''}`}>
          <button className="fav-go ellipsis" onClick={() => open(f)}><Star aria-hidden />{f.label}</button>
          <button className="fav-x" onClick={() => togglePin(f)} aria-label={`Unpin ${f.label}`}><X /></button>
        </span>
      ))}
      {here && !isPinned(favs, 'tab', tab) && favs.length > 0 && <button className="fav-add" onClick={() => togglePin({ kind: 'tab', id: tab, label: here.short })} aria-label={`Pin ${here.label}`} title="Pin this screen"><Plus /></button>}
    </div>
  );
}

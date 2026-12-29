// Global dialogs (menu, saves, settings, confirm) and the in-game modal slot (decisions, game over).

import { AirportQualModal } from '../modals/AirportQualModal';
import { WelcomeModal } from '../modals/WelcomeModal';
import { TenderModal } from '../modals/TenderModal';
import { BookOpenText, ClipboardList, Download, FolderOpen, Home, Keyboard, Lightbulb, Play, PlusCircle, RefreshCw, Save, Settings as SettingsIcon, Sparkles, Trash2, Upload, Volume2 } from 'lucide-react';
import { BugReportsModal } from '../modals/BugReportModals';
import { IMPORT_ACCEPT, saveTextOf } from '../importFile';
import { sound, SOUND_MEANING } from '../sound';
import { TERMINAL, TRACKS } from '../music';
import { HeadUnlockedModal } from '../modals/HeadUnlockedModal';
import { CounterReplyModal, DeliveredModal, FollowDeliveryModal, RouteNewsModal } from '../modals/PopModals';
import { CallModal } from '../modals/CallModal';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
// v0.18 the person sheet (monthly roster) in its own chunk.
const PersonSheet = lazy(() => import('../modals/PersonSheet'));
const CrewMonthModal = lazy(() => import('../modals/CrewMonthModal'));
// v0.19 the Network dialogs (route page, launch wizard, rotation move) in their own chunk.
const NetworkModals = lazy(() => import('../screens/network/modals'));
import { DAY, fmtDate } from '../../engine/core/time';
import { AUTOSAVE_SLOT, MONTH_SLOT, SCENARIO_SLOT, SLOTS, autosaveSlot, deleteSlot, deserialize, listSaves, loadFromSlot, serialize, type SaveMeta } from '../../engine/save';
import { SCENARIO_BY_ID } from '../../engine/scenario';
import { ScenarioModal, ScenarioResultModal } from '../modals/ScenarioModals';
import { Modal, Seg, Toggle } from '../components/ui';
import { Help } from '../components/Help';
import { DietRows, OpsLogSheet } from '../shell/OpsLog';
import { KeyBindings, KeysModal } from './KeyBindings';
import { DecisionModal } from '../modals/DecisionModal';
import { CheckModal } from '../modals/CheckModal';
import { HireModal } from '../modals/HireModal';
import { RoundUpModal } from '../modals/RoundUpModal';
import { ContractModal } from '../modals/ContractModal';
import { OfferModal } from '../modals/OfferModal';
import { BlockSheet } from '../modals/BlockSheet';
import { DutyModal } from '../modals/DutyModal';
import { SubcharterModal } from '../modals/SubcharterModal';
import { TrainModal } from '../modals/TrainModal';
import { LiveryModal } from '../modals/LiveryModal';
import { MoveCrewModal } from '../modals/MoveCrewModal';
import { CareersModal, UpgradeModal } from '../modals/CareersModal';
import { CadetModal } from '../modals/CadetModal';
import { CrewBaseModal } from '../modals/CrewBaseModal';
import { CrewTuneModal } from '../modals/CrewTuneModal';
import { ClassesModal } from '../modals/ClassesModal';
import { ClassPlanModal, RemoveRatingModal } from '../modals/ClassPlanModal';
import { ConvertModal } from '../modals/ConvertModal';
import { AcquireModal } from '../modals/AcquireModal';
import { AocModal } from '../modals/AocModal';
import { LoiModal } from '../modals/LoiModal';
import { RfpModal } from '../modals/RfpModal';
import { SpotModal } from '../modals/SpotModal';
import { RefitModal } from '../modals/RefitModal';
import { LeaseModal } from '../modals/LeaseModal';
import { SellModal } from '../modals/SellModal';
import { ReregModal } from '../modals/ReregModal';
import { DistressModal, FinancingModal } from '../modals/FinanceModals';
import { ApprovalModal } from '../modals/ApprovalModal';
import { LadderStepModal } from '../modals/LadderStepModal';
import { WhatsNewModal } from '../modals/WhatsNewModal';
import { CrewControlModal } from '../modals/CrewControlModal';
import { ProblemModal } from '../modals/ProblemModal';
import { GlossaryModal } from '../modals/GlossaryModal';
import { TripMoveModal } from '../modals/TripMoveModal';
import { MaintMoveModal } from '../modals/MaintMoveModal';
import { PositionModal } from '../modals/PositionModal';
import { ClientModal, OutlookModal, RivalModal, WorldEventModal } from '../modals/V08Modals';
import { CURRENT } from '../../data/whatsNew';
import { DEVICE_NAME, deviceLabel, deviceNow, type DevicePref, detectedDevice, INPUT_NAME, UI_SCALE, type UiSize, uiSizeNow, uiZoomNow } from '../device';
import { PACE_HINT, PACE_LABEL, PACES, spellView } from '../../engine/ops/director';
import type { GameState } from '../../engine/core/types';

/** 'quiet days until Thu 4 Mar' / 'busy days until …' (the director's current spell). */
function spellText(g: GameState): string {
  const v = spellView(g);
  return `${v.quiet ? 'quiet' : 'busy'} days until ${fmtDate(v.until)}`;
}
import { int, money } from '../format';
import { offline, promptInstall } from '../offline';
import { store, useStore } from '../store';
import { deleteIdbSave, idbSaveMetas, loadIdbSave, moveSlotsToIdb } from '../idbSaves';
import { mergeSaves } from '../saveList';
import { defaultRules, headsView, setHeadRules } from '../../engine/ops/heads';
import { BriefModal, CompareModal, LegModal, SearchModal } from '../modals/QolModals';

function GameOverModal() {
  const s = useStore();
  const g = s.game!;
  const days = Math.max(1, Math.round(((g.gameOver?.t ?? g.now) - g.started) / DAY));
  const auto = listSaves().find((m) => m.slot === autosaveSlot(g));
  if (s.modal) return null;
  return (
    <Modal title="Operations suspended">
      <p className="muted">{g.gameOver?.reason}</p>
      <div className="small mt-12">
        {g.company.name} operated {int(days)} days and flew {int(g.stats.legs)} revenue legs ({int(Math.round(g.stats.blockMin / 60))} BH) for {int(g.stats.contractsDone)} completed contracts.
        {g.stats.bestMonthProfit > 0 ? ` Best month: ${money(g.stats.bestMonthProfit)} profit.` : ''}
      </div>
      {auto && <div className="tiny dim mt-8">The autosave is from before the suspension ({auto.date}); Continue on the title screen resumes from there.</div>}
      <div className="row gap-8 mt-16 wrap">
        <button className="btn btn-primary" onClick={() => store.openModal({ kind: 'saves', mode: 'load' })}><FolderOpen /> Load a save</button>
        <button className="btn" onClick={() => { store.quitToTitle(); store.setScreen('newgame'); }}><PlusCircle /> New game</button>
        <button className="btn btn-ghost" onClick={() => store.quitToTitle()}><Home /> Back to title</button>
      </div>
    </Modal>
  );
}

export function GameModals() {
  const s = useStore();
  const g = s.game;
  if (!g) return null;
  // v0.12 a scenario's end (or its company failing): the results card.
  if (g.scen && g.gameOver) return <ScenarioResultModal />;
  if (g.gameOver) return <GameOverModal />;
  // While decisions hold time (setting) the oldest opens by itself, unless set aside with 'Look first'
  // (the amber pause badge re-opens it); otherwise the Inbox pins them.
  if (!s.modal && s.decisionOpen) return <DecisionModal />;
  return null;
}

/** v0.30.9 Settings: each hired head's rules back to the defaults (Company › Team keeps the details). */
function HeadRulesReset({ g }: { g: GameState }) {
  const changed = headsView(g).filter((h) => h.person && JSON.stringify(h.rules) !== JSON.stringify(defaultRules(h.id)));
  if (!changed.length) return null;
  return (
    <div className="set-row"><div><b>Department rules</b><div className="tiny dim">{changed.map((h) => h.title).join(', ')} changed</div></div>
      <div className="row gap-4 wrap">
        {changed.map((h) => <button key={h.id} className="btn btn-sm" onClick={() => store.act((gg) => setHeadRules(gg, h.id, defaultRules(h.id)), { toastOk: false })} title={`Reset ${h.title}`}>{h.title}</button>)}
        {changed.length > 1 && <button className="btn btn-sm btn-ghost" onClick={() => store.act((gg) => { for (const h of changed) setHeadRules(gg, h.id, defaultRules(h.id)); return { ok: true }; }, { toastOk: false })}>Reset all</button>}
      </div>
    </div>
  );
}

const SAVE_NOTE = 'The game saves itself at each month end, when you pause and when you leave. Saves live in this browser: export a file to back up or move devices.';

/** 'Since 4 Mar 2027' for confirm dialogs: when the running game was last written to the autosave. */
function unsavedSince(): string {
  const g = store.game;
  if (!g) return '';
  return store.savedNow >= 0 ? `since ${fmtDate(store.savedNow)}` : 'since this session started';
}

/** Runs `go` at once on the title screen; while a game runs, asks first. */
function confirmReplace(title: string, confirm: string, go: () => void) {
  const g = store.game;
  if (!g || g.gameOver) return go();
  store.openModal({ kind: 'confirm', title, confirm, body: `This replaces the game you are playing. Progress ${unsavedSince()} that is not in a save will be lost.`, onConfirm: go });
}

// ---------- menus & dialogs ----------

function MenuModal() {
  const fileRef = useRef<HTMLInputElement>(null);
  const exportSave = () => {
    const g = store.game;
    if (!g) return;
    const blob = new Blob([serialize(g)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${g.company.name.replace(/\W+/g, '-').toLowerCase()}-${fmtDate(g.now).replace(/ /g, '-')}.blockhours.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <Modal title="Menu" onClose={() => store.closeModal()}>
      <div className="menu-list">
        <button className="menu-item" onClick={() => store.closeModal()}><Play /> Resume</button>
        <button className="menu-item" onClick={() => store.openModal({ kind: 'saves', mode: 'save' })}><Save /> Save game <Help title="Saves" className="help-end">{SAVE_NOTE}</Help></button>
        <button className="menu-item" onClick={() => store.openModal({ kind: 'saves', mode: 'load' })}><FolderOpen /> Load game</button>
        <button className="menu-item" onClick={exportSave}><Download /> Export save file</button>
        <button className="menu-item" onClick={() => fileRef.current?.click()}><Upload /> Import save file</button>
        <button className="menu-item" onClick={() => store.openModal({ kind: 'settings' })}><SettingsIcon /> Settings</button>
        <button className="menu-item" onClick={() => store.openModal({ kind: 'keys' })}><Keyboard /> Key bindings</button>
        {/* v0.16.1 bug reports: the list (Export all). v0.17.1 a report is made with the corner button (ui/BugCorner.tsx). */}
        <button className="menu-item" onClick={() => store.openModal({ kind: 'bugReports' })}><ClipboardList /> Bug reports</button>
        {offline.updateReady && <button className="menu-item" onClick={() => { store.saveAuto(true); location.reload(); }}><RefreshCw /> Save & restart to update</button>}
        <button className="menu-item danger" onClick={() => store.quitToTitle()}><Home /> Save & quit to title</button>
      </div>
      <input ref={fileRef} type="file" accept={IMPORT_ACCEPT} hidden onChange={(e) => importFile(e.target.files?.[0])} />
      {!store.settings.autosave && <div className="tiny warn mt-12">Autosave is off: the game saves only when you save it or quit to the title.</div>}
    </Modal>
  );
}

function importFile(file?: File) {
  if (!file) return;
  // v0.27.2 a save, a zipped save or a bug report export (its current save): importFile.ts.
  file.arrayBuffer().then((buf) => saveTextOf(new Uint8Array(buf))).then((text) => {
    try {
      const g = deserialize(text);
      confirmReplace('Import this save?', 'Import', () => {
        store.loadGame(g);
        store.toast('good', 'Save imported', `${g.company.name} · ${fmtDate(g.now)}`);
      });
    } catch (e) {
      store.toast('bad', 'Import failed', (e as Error).message);
    }
  }, (e) => store.toast('bad', 'Import failed', (e as Error).message));
}

/** 'Autosave', 'Scenario autosave', 'Slot 2'. */
const slotName = (slot: string): string => (slot === AUTOSAVE_SLOT ? 'Autosave' : slot === SCENARIO_SLOT ? 'Scenario autosave' : slot === MONTH_SLOT ? 'Start of the month' : `Slot ${slot}`);

function SavesModal({ mode }: { mode: 'save' | 'load' }) {
  const [, force] = useState(0);
  // v0.30.10 slots 1-5 and the monthly backup live in IndexedDB (ui/idbSaves.ts): old slots move there first, then
  // their lines arrive a moment later. A slot in both places shows its newer copy.
  const [idb, setIdb] = useState<SaveMeta[]>([]);
  const refresh = () => void moveSlotsToIdb().then(idbSaveMetas).then(setIdb);
  useEffect(refresh, []);
  const saves = mergeSaves(listSaves(), idb);
  const inIdb = (slot: string) => { const m = saves.find((x) => x.slot === slot); return !!m && idb.includes(m); };
  const fileRef = useRef<HTMLInputElement>(null);
  // v0.30.9 the monthly backup sits under the autosave ("load last month").
  const slots = mode === 'save' ? SLOTS : [AUTOSAVE_SLOT, ...(saves.some((x) => x.slot === MONTH_SLOT) ? [MONTH_SLOT] : []), ...(saves.some((x) => x.slot === SCENARIO_SLOT) ? [SCENARIO_SLOT] : []), ...SLOTS];
  const auto = (slot: string) => slot === AUTOSAVE_SLOT || slot === SCENARIO_SLOT || slot === MONTH_SLOT;
  const back = () => store.openModal({ kind: 'saves', mode });
  const save = (slot: string) => {
    const name = store.game?.company.name;
    // v0.25 (perf) compressed off the main thread; the toast and the slot's line follow when it is written.
    store.saveToSlotSoon(slot, (ok) => {
      if (ok) {
        store.toast('good', 'Game saved', `${name} · ${slotName(slot)}`);
        refresh();
        force((x) => x + 1);
      } else store.toast('bad', 'Could not save', 'Storage is full. Delete an old save slot, then try again.');
    });
  };
  const load = (slot: string) => {
    if (inIdb(slot)) {
      void loadIdbSave(slot).then((g) => g && store.loadGame(g)).catch((e) => store.toast('bad', 'Could not load', (e as Error).message));
      return;
    }
    try {
      const g = loadFromSlot(slot);
      if (g) store.loadGame(g);
    } catch (e) {
      store.toast('bad', 'Could not load', (e as Error).message);
    }
  };
  const onSlot = (slot: string) => {
    const m = saves.find((x) => x.slot === slot);
    if (mode === 'save') {
      if (!m) return save(slot);
      store.openModal({ kind: 'confirm', title: `Overwrite ${m.company}?`, confirm: 'Overwrite', body: `${slotName(slot)} holds ${m.company} on ${m.date}. That save will be replaced.`, onConfirm: () => { save(slot); back(); } });
    } else if (m) confirmReplace(`Load ${m.company}${auto(slot) ? ` (${slotName(slot).toLowerCase()})` : ''}?`, 'Load', () => load(slot));
  };
  const del = (slot: string) => {
    const m = saves.find((x) => x.slot === slot);
    store.openModal({ kind: 'confirm', title: `Delete ${m?.company ?? `slot ${slot}`}?`, confirm: 'Delete', danger: true, body: m ? `${m.company} on ${m.date} will be deleted. This cannot be undone.` : 'This cannot be undone.', onConfirm: () => { deleteSlot(slot); void deleteIdbSave(slot).then(() => { refresh(); back(); }); } });
  };
  return (
    <Modal title={mode === 'save' ? 'Save game' : 'Load game'} icon={mode === 'save' ? <Save className="accent" /> : <FolderOpen className="accent" />} onClose={() => store.closeModal()} footer={
      mode === 'load' ? <button className="btn" onClick={() => fileRef.current?.click()}><Upload /> Import from file</button> : undefined
    }>
      <div className="slots">
        {slots.map((slot) => {
          const m = saves.find((x) => x.slot === slot);
          return (
            <div key={slot} className={`slot${m ? '' : ' slot-empty'}`}>
              <button className="slot-main" disabled={mode === 'load' && !m} onClick={() => onSlot(slot)}>
                <span className="slot-color" style={{ background: m?.color ?? 'transparent' }} />
                <div className="grow">
                  {/* v0.19.5 a filled slot is named after its airline; the slot number moves to the line below. */}
                  <b>{m ? m.company : slotName(slot)}</b>
                  <div className="small muted">{m ? `${slotName(slot)} · ${m.scen && SCENARIO_BY_ID[m.scen] ? `${SCENARIO_BY_ID[m.scen].name} · ` : ''}${m.date} · ${money(m.cash)} · ${m.fleet} aircraft` : 'Empty'}</div>
                  {m && <div className="tiny dim">Saved {new Date(m.savedAt).toLocaleString()}</div>}
                </div>
                <span className="small accent">{mode === 'save' ? (m ? 'Overwrite' : 'Save') : m ? 'Load' : ''}</span>
              </button>
              {m && !auto(slot) && (
                <button className="btn btn-ghost btn-icon btn-sm" onClick={() => del(slot)} aria-label="Delete save"><Trash2 /></button>
              )}
            </div>
          );
        })}
      </div>
      <input ref={fileRef} type="file" accept={IMPORT_ACCEPT} hidden onChange={(e) => importFile(e.target.files?.[0])} />
    </Modal>
  );
}

/** v0.9 §S.5 Settings › Sound: master, volume, categories, ambience and the Test sounds list. */
/** v0.12 the piece playing now and a Next button (the name refreshes every few seconds while Settings is open). */
function MusicNowPlaying({ dim }: { dim: boolean }) {
  const [name, setName] = useState(() => sound.musicTrack);
  useEffect(() => {
    const id = setInterval(() => setName(sound.musicTrack), 3000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className={`set-row ${dim ? 'v9-dim' : ''}`}>
      {/* v0.15 the menus play Terminal (a lounge piece of their own, not in the game's turns): no next piece there. */}
      <div><b>Now playing</b><div className="tiny dim">{name ?? 'Starts after your first tap'} · {name === TERMINAL.name ? 'on the title screen; in a game: ' : ''}{TRACKS.map((t) => t.name).join(', ')}</div></div>
      <button className="btn btn-sm" disabled={!name || name === TERMINAL.name} onClick={() => { sound.nextMusicTrack(); setTimeout(() => setName(sound.musicTrack), 50); }}>Next piece</button>
    </div>
  );
}

function SoundSettings() {
  const s = useStore();
  const st = s.settings;
  const [testing, setTesting] = useState(false);
  const cats = (k: keyof typeof st.soundCats, v: boolean) => store.setSettings({ soundCats: { ...st.soundCats, [k]: v } });
  const off = !st.sound;
  return (
    <>
      <div className="set-head upper dim">Sound</div>
      <div className="set-row"><div><b>Sound</b> <Help title="Sound">Real cabin chimes: HI-LO for a new offer, HI when something needs you, LO for calm news. The urgent alarm is only for crew. Test sounds, below, plays each one.</Help></div><Toggle on={st.sound} onChange={(v) => store.setSettings({ sound: v })} label="Sound" /></div>
      <div className={`set-row ${off ? 'v9-dim' : ''}`}><div><b>Volume</b></div><input type="range" min={0} max={1} step={0.05} value={st.volume} aria-label="Volume" style={{ width: 200, ['--fill' as string]: `${st.volume * 100}%` }} onChange={(e) => store.setSettings({ volume: Number(e.target.value) })} /></div>
      {/* v0.27.7 the sound diet: one sound per kind of event (also from the speaker in the Ops log). */}
      <div className={`set-row set-col ${off ? 'v9-dim' : ''}`}><div><b>Event sounds</b> <Help title="Event sounds">One sound per kind of event. Tap a sound to try the next one. Needs you always sounds. The rest wait 2 minutes between repeats and stay quiet at 4×.</Help></div><DietRows /></div>
      <div className={`set-row ${off ? 'v9-dim' : ''}`}><div><b>UI clicks</b></div><Toggle on={st.soundCats.ui} onChange={(v) => cats('ui', v)} label="UI clicks" /></div>
      <div className={`set-row ${off ? 'v9-dim' : ''}`}><div><b>Music</b><div className="tiny dim">{TRACKS.length} pieces</div></div><Toggle on={st.music} onChange={(v) => store.setSettings({ music: v })} label="Music" /></div>
      <MusicNowPlaying dim={off || !st.music} />
      <div className={`set-row ${off || !st.music ? 'v9-dim' : ''}`}><div><b>Music volume</b></div><input type="range" min={0} max={1} step={0.05} value={st.musicVolume} aria-label="Music volume" style={{ width: 200, ['--fill' as string]: `${st.musicVolume * 100}%` }} onChange={(e) => store.setSettings({ musicVolume: Number(e.target.value) })} /></div>
      <div className={`set-row ${off ? 'v9-dim' : ''}`}><div><b>Ambience</b><div className="tiny dim">Faint, in the background of the game</div></div><Seg value={st.ambience} onChange={(v) => store.setSettings({ ambience: v })} options={[{ value: 'off', label: 'Off' }, { value: 'cabin', label: 'Cabin' }, { value: 'terminal', label: 'Terminal' }]} /></div>
      <div className="set-row"><div><b>Test sounds</b><div className="tiny dim">Each sound and what it means</div></div><button className="btn btn-sm" onClick={() => setTesting(!testing)} aria-expanded={testing}><Volume2 /> {testing ? 'Hide' : 'Show'}</button></div>
      {testing && (
        <div className="v9-tests" role="list">
          {SOUND_MEANING.map((x) => (
            <div key={x.id} className="v9-test" role="listitem">
              <div className="grow col"><b className="small">{x.name}</b><span className="tiny muted">{x.meaning}</span></div>
              <button className="btn btn-icon v9-play" onClick={() => sound.test(x.id)} aria-label={`Play ${x.name}`}><Play /></button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const DEVICE_PREFS: { value: DevicePref; label: string }[] = [
  { value: 'auto', label: 'Auto' }, { value: 'iphone', label: 'iPhone' }, { value: 'ipad', label: 'iPad' }, { value: 'computer', label: 'Computer' },
];
const SIZE_LABEL: Record<UiSize, string> = { small: 'Smaller', normal: 'Normal', large: 'Larger' };

/** v0.12 Settings › Display: the device the game detected (and the override), the UI size and the keyboard shortcuts. */
function DeviceSettings() {
  const st = useStore().settings;
  const found = detectedDevice();
  const d = deviceNow();
  const how = [INPUT_NAME[d.input], d.standalone ? 'home-screen app' : 'in the browser'].join(' · ');
  const zoom = uiZoomNow();
  const size = uiSizeNow();
  const sizeHint = st.uiSize === 'auto' ? `Auto: ${SIZE_LABEL[size]}${zoom !== 1 ? ` (${Math.round(zoom * 100)} %)` : ''}` : zoom !== UI_SCALE[size] ? `${Math.round(zoom * 100)} % in this window; more when it is bigger` : 'Text and buttons';
  return (
    <>
      <div className="set-row dv-device">
        <div><b>Device</b><div className="tiny dim">{st.device === 'auto' ? `Auto: ${deviceLabel(found)}` : `${DEVICE_NAME[d.kind]} (detected: ${deviceLabel(found)})`} · {how}</div></div>
        <Seg value={st.device} onChange={(v) => store.setSettings({ device: v })} options={DEVICE_PREFS} />
      </div>
      {d.form !== 'phone' && (
        <div className="set-row dv-size">
          <div><b>Size</b><div className="tiny dim">{sizeHint}</div></div>
          <Seg value={st.uiSize} onChange={(v) => store.setSettings({ uiSize: v })} options={[{ value: 'auto', label: 'Auto' }, { value: 'small', label: 'Smaller' }, { value: 'normal', label: 'Normal' }, { value: 'large', label: 'Larger' }]} />
        </div>
      )}
    </>
  );
}

function SettingsModal() {
  const s = useStore();
  const st = s.settings;
  const hintsOff = st.hintsSeen.length + st.screenHintsSeen.length;
  return (
    <Modal title="Settings" icon={<SettingsIcon className="accent" />} onClose={() => store.closeModal()}>
      <div className="settings">
        <div className="set-head upper dim">Gameplay</div>
        <div className="set-row sc-pace"><div><b>Pace</b><div className="tiny dim">{PACE_HINT[st.pace]}</div>{s.game && !s.game.gameOver && <div className="tiny dim">Now: {spellText(s.game)}</div>}</div><Seg value={st.pace} onChange={(v) => store.setSettings({ pace: v })} options={PACES.map((p) => ({ value: p, label: PACE_LABEL[p] }))} /></div>
        <div className="set-row"><div><b>Autosave</b><div className="tiny dim">At each month end, when you pause and when you leave</div></div><Toggle on={st.autosave} onChange={(v) => store.setSettings({ autosave: v })} /></div>
        <div className="set-row"><div><b>Practice mode</b> <Help title="Practice mode">Every event pauses the game, so you can look at each one and learn what it means.</Help></div><Toggle on={st.practice} onChange={(v) => store.setSettings({ practice: v })} /></div>
        <div className="set-row"><div><b>Morning brief</b><div className="tiny dim">When a game opens</div></div><Toggle on={st.brief} onChange={(v) => store.setSettings({ brief: v })} /></div>
        {s.game && !s.game.gameOver && <HeadRulesReset g={s.game} />}
        {st.muted.length > 0 && <div className="set-row"><div><b>Muted messages</b><div className="tiny dim">{st.muted.length} kind{st.muted.length === 1 ? '' : 's'}, still in the Inbox</div></div><button className="btn btn-sm" onClick={() => store.setSettings({ muted: [] })}>Unmute all</button></div>}
        <div className="set-row"><div><b>Pause for decisions</b></div><Toggle on={st.autoPause.decision} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, decision: v } })} /></div>
        <div className="set-row"><div><b>Pause for urgent offers</b><div className="tiny dim">AOG cover, repatriation and other short-notice work</div></div><Toggle on={st.autoPause.urgentOffer} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, urgentOffer: v } })} /></div>
        <div className="set-row"><div><b>Pause for AOG</b></div><Toggle on={st.autoPause.aog} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, aog: v } })} /></div>
        <div className="set-row"><div><b>Pause for crew shortages</b><div className="tiny dim">A seat in the next 12 h has nobody to fill it</div></div><Toggle on={st.autoPause.crewShortage} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, crewShortage: v } })} /></div>
        <div className="set-row"><div><b>Pause for crew out of hours</b></div><Toggle on={st.autoPause.crewHours} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, crewHours: v } })} /></div>
        <div className="set-row"><div><b>Pause for your rules</b><div className="tiny dim">Watch desk rules</div></div><Toggle on={st.autoPause.rule} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, rule: v } })} /></div>
        <div className="set-row"><div><b>Pause for network news</b><div className="tiny dim">A route study done, a route launched</div></div><Toggle on={st.autoPause.network} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, network: v } })} /></div>
        <div className="set-row"><div><b>Pause when a contract starts</b></div><Toggle on={st.autoPause.contractStart} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, contractStart: v } })} /></div>
        <div className="set-row"><div><b>Pause at month end</b></div><Toggle on={st.autoPause.monthEnd} onChange={(v) => store.setSettings({ autoPause: { ...st.autoPause, monthEnd: v } })} /></div>
        <SoundSettings />
        <div className="set-head upper dim">Display</div>
        <div className="set-row"><div><b>Map animations</b><div className="tiny dim">Flying aircraft on maps</div></div><Toggle on={st.mapAnimations} onChange={(v) => store.setSettings({ mapAnimations: v })} /></div>
        {/* v0.15 the Map's 3D globe: Off hides its button (and puts the flat map back). */}
        <div className="set-row"><div><b>3D globe</b><div className="tiny dim">Button on the Map</div></div><Toggle on={st.globe} onChange={(v) => store.setSettings(v ? { globe: true } : { globe: false, globeView: false })} /></div>
        {st.globe && <div className="set-row"><div><b>Globe turns when idle</b></div><Toggle on={st.globeSpin} onChange={(v) => store.setSettings({ globeSpin: v })} /></div>}
        <div className="set-row"><div><b>Map tilt</b><div className="tiny dim">When zoomed in close</div></div><Toggle on={st.mapTilt} onChange={(v) => store.setSettings({ mapTilt: v })} /></div>
        {(deviceNow().kind === 'ipad' || st.topGap !== 'auto') && <div className="set-row"><div><b>Top bar spacing</b> <Help title="Top bar spacing">Moves the game below the frosted strip iPadOS adds at the top of the screen.</Help></div><Seg value={String(st.topGap)} onChange={(v) => store.setSettings({ topGap: v === 'auto' ? 'auto' : (Number(v) as 0 | 16 | 28 | 40) })} options={[{ value: 'auto', label: 'Auto' }, { value: '0', label: 'Off' }, { value: '16', label: '16' }, { value: '28', label: '28' }, { value: '40', label: '40' }]} /></div>}
        <DeviceSettings />
        {/* v0.24.1 Key bindings: every shortcut and its key, changed here (on this device). Touch-only: tucked behind a button. */}
        <div className="set-head upper dim">Key bindings</div>
        {deviceNow().input === 'touch'
          ? <div className="set-row"><div><b>Keyboard shortcuts</b> <Help title="Key bindings">For a keyboard: a Mac, a PC, or an iPad with a keyboard attached.</Help></div><button className="btn btn-sm" onClick={() => store.openModal({ kind: 'keys' })}><Keyboard /> Show</button></div>
          : <div className="set-row kb-set"><KeyBindings /></div>}
        <div className="set-head upper dim">Plain language</div>
        <div className="set-row"><div><b>Glossary</b></div><button className="btn btn-sm" onClick={() => store.openModal({ kind: 'glossary' })}><BookOpenText /> Open</button></div>
        <div className="set-row"><div><b>First-time hints</b>{hintsOff > 0 && <div className="tiny dim">{hintsOff} switched off (screens and problems)</div>}</div><button className="btn btn-sm" onClick={() => store.setSettings({ hintsSeen: [], screenHintsSeen: [], screenHintsFolded: [] })} disabled={!hintsOff && !st.screenHintsFolded.length}><Lightbulb /> Show again</button></div>
        <div className="set-head upper dim">About</div>
        <div className="set-row"><div><b>What's new</b><div className="tiny dim">{CURRENT.version} {CURRENT.name}</div></div><button className="btn btn-sm" onClick={() => store.openModal({ kind: 'whatsNew', all: true })}><Sparkles /> Show</button></div>
        <div className="set-row"><div><b>Offline play</b><div className="tiny dim">{offline.ready ? 'Installed — the game works without internet.' : 'Caches after the first online visit.'}</div></div>
          {offline.installPrompt ? <button className="btn btn-sm" onClick={() => void promptInstall()}><Download /> Install app</button> : <span className={`badge ${offline.ready ? 'good' : ''}`}>{offline.ready ? 'Ready' : 'Pending'}</span>}
        </div>
      </div>
    </Modal>
  );
}

function ConfirmModal({ title, body, confirm, keep, danger, onConfirm }: { title: string; body: string; confirm: string; keep?: string; danger?: boolean; onConfirm: () => void }) {
  return (
    <Modal title={title} onClose={() => store.closeModal()} footer={
      <>
        <button className="btn" onClick={() => store.closeModal()}>{keep ?? 'Cancel'}</button>
        <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} data-enter onClick={() => { store.closeModal(); onConfirm(); }}>{confirm}</button>
      </>
    }>
      <p className="muted">{body}</p>
    </Modal>
  );
}

export function GlobalModals() {
  const s = useStore();
  const m = s.modal;
  if (!m) return null;
  switch (m.kind) {
    case 'menu': return <MenuModal />;
    // v0.27.7 the phone's Ops log, full screen.
    case 'opsLog': return s.game ? <OpsLogSheet /> : null;
    case 'search': return s.game ? <SearchModal /> : null;
    case 'brief': return s.game ? <BriefModal /> : null;
    case 'leg': return s.game ? <LegModal flightId={m.flightId} /> : null;
    case 'compare': return s.game ? <CompareModal offerIds={m.offerIds} /> : null;
    case 'bugReports': return <BugReportsModal />;
    case 'scenario': return s.game ? <ScenarioModal /> : null;
    case 'saves': return <SavesModal mode={m.mode} />;
    case 'settings': return <SettingsModal />;
    case 'confirm': return <ConfirmModal {...m} />;
    case 'keys': return <KeysModal />;
    case 'offer': return s.game ? <OfferModal offerId={m.offerId} neg={m.neg} /> : null;
    case 'contract': return s.game ? <ContractModal contractId={m.contractId} /> : null;
    case 'decision': return s.game ? <DecisionModal decisionId={m.decisionId} /> : null;
    case 'hire': return s.game ? <HireModal {...m} /> : null;
    case 'roundUp': return s.game ? <RoundUpModal family={m.family} target={m.target} /> : null;
    case 'train': return s.game ? <TrainModal crewId={m.crewId} /> : null;
    case 'crewMonth': return s.game ? <Suspense fallback={null}><CrewMonthModal /></Suspense> : null;
    case 'person': return s.game ? <Suspense fallback={null}><PersonSheet key={m.crewId} crewId={m.crewId} back={m.back} /></Suspense> : null;
    case 'check': return s.game ? <CheckModal aircraftId={m.aircraftId} checkKind={m.checkKind} replace={m.replace} restFit={m.restFit} backToRefit={m.backToRefit} suggest={m.suggest} after={m.after} /> : null;
    case 'sheet': return s.game ? <BlockSheet refs={m.refs} idle={m.idle} /> : null;
    case 'duty': return s.game ? <DutyModal id={m.id} /> : null;
    case 'subcharter': return s.game ? <SubcharterModal key={m.flightIds?.join(',') ?? m.flightId ?? m.contractId} contractId={m.contractId} flightId={m.flightId} rivalId={m.rivalId} flightIds={m.flightIds} back={m.back} /> : null;
    case 'livery': return s.game ? <LiveryModal target={m.target} /> : null;
    case 'convert': return s.game ? <ConvertModal key={m.crewIds.join()} crewIds={m.crewIds} family={m.family} onBooked={m.onBooked} advice={m.advice} /> : null;
    case 'classes': return s.game ? <ClassesModal /> : null;
    case 'moveCrew': return s.game ? <MoveCrewModal key={m.hint ? `${m.hint.family}:${m.hint.role}` : 'any'} hint={m.hint} /> : null;
    case 'careers': return s.game ? <CareersModal key={`${m.group}:${m.family}`} group={m.group} family={m.family} /> : null;
    case 'upgrade': return s.game ? <UpgradeModal key={`${m.group}:${m.family}:${m.picks?.join() ?? ''}`} group={m.group} family={m.family} picks={m.picks} /> : null;
    case 'cadets': return s.game ? <CadetModal /> : null;
    case 'crewBases': return s.game ? <CrewBaseModal /> : null;
    case 'crewTune': return s.game ? <CrewTuneModal /> : null;
    case 'classPlan': return s.game ? <ClassPlanModal family={m.family} group={m.group} crewIds={m.crewIds} onBooked={m.onBooked} /> : null;
    case 'airportQual': return s.game ? <AirportQualModal code={m.code} family={m.family} crewIds={m.crewIds} back={m.back} /> : null;
    case 'removeRating': return s.game ? <RemoveRatingModal key={m.crewIds.join()} crewIds={m.crewIds} family={m.family} back={m.back} onDone={m.onDone} /> : null;
    case 'acquire': return s.game ? <AcquireModal offerId={m.offerId} /> : null;
    // v0.17 the aircraft market (lane market-ui fills them).
    case 'rfp': return s.game ? <RfpModal typeId={m.typeId} /> : null;
    case 'loi': return s.game ? <LoiModal offerId={m.offerId} /> : null;
    case 'aoc': return s.game ? <AocModal family={m.family} /> : null;
    case 'spot': return s.game ? <SpotModal family={m.family} /> : null;
    case 'refit': return s.game ? <RefitModal key={m.aircraftId} aircraftId={m.aircraftId} layout={m.layout} offerId={m.offerId} rest={m.rest || m.section === 'rest'} restOption={m.restOption} after={m.after} /> : null;
    case 'lease': return s.game ? <LeaseModal aircraftId={m.aircraftId} tab={m.tab} /> : null;
    case 'sell': return s.game ? <SellModal aircraftId={m.aircraftId} /> : null;
    case 'rereg': return s.game ? <ReregModal aircraftId={m.aircraftId} /> : null;
    case 'financing': return s.game ? <FinancingModal key={`${m.what}:${m.id ?? ''}`} what={m.what} id={m.id} /> : null;
    case 'distress': return s.game ? <DistressModal key={m.id} id={m.id} /> : null;
    case 'approval': return s.game ? <ApprovalModal id={m.id} /> : null;
    case 'ladderStep': return s.game ? <LadderStepModal messageId={m.messageId} /> : null;
    case 'whatsNew': return <WhatsNewModal all={m.all} />;
    case 'crewControl': return s.game ? <CrewControlModal key={m.flightId} flightId={m.flightId} fix={m.fix} /> : null;
    case 'problem': return s.game ? <ProblemModal subject={m.subject} hint={m.hint} /> : null;
    case 'glossary': return <GlossaryModal term={m.term} />;
    case 'tripMove': return s.game ? <TripMoveModal key={`${m.flightId}>${m.targetId}`} flightId={m.flightId} targetId={m.targetId} back={m.back} /> : null;
    case 'position': return s.game ? <PositionModal key={`${m.aircraftId}@${m.from}`} aircraftId={m.aircraftId} from={m.from} /> : null;
    case 'maintMove': return s.game ? <MaintMoveModal key={`${m.maintId}@${m.start}`} maintId={m.maintId} start={m.start} /> : null;
    case 'client': return s.game ? <ClientModal clientId={m.clientId} /> : null;
    case 'rival': return s.game ? <RivalModal rivalId={m.rivalId} /> : null;
    case 'outlook': return s.game ? <OutlookModal /> : null;
    case 'worldEvent': return s.game ? <WorldEventModal eventId={m.eventId} /> : null;
    case 'tender': return s.game ? <TenderModal tenderId={m.tenderId} /> : null;
    case 'headUnlocked': return s.game ? <HeadUnlockedModal key={m.id} id={m.id} ids={m.ids} /> : null;
    case 'counterReply': return s.game ? <CounterReplyModal {...m} /> : null;
    case 'offerCall': return s.game ? <CallModal key={m.offerId} offerId={m.offerId} aircraftId={m.aircraftId} /> : null;
    case 'delivered': return s.game ? <DeliveredModal aircraftId={m.aircraftId} /> : null;
    case 'routeNews': return s.game ? <RouteNewsModal routeId={m.routeId} what={m.what} title={m.title} body={m.body} /> : null;
    case 'followDelivery': return s.game ? <FollowDeliveryModal aircraftId={m.aircraftId} /> : null;
    case 'welcome': return s.game ? <WelcomeModal /> : null;
    case 'route': case 'routeLaunch': case 'routeBuild': case 'rotationMove': case 'routeAction': case 'routeEdit': return s.game ? <Suspense fallback={null}><NetworkModals m={m} /></Suspense> : null;
  }
}

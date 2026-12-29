// Bridges the engine and React: owns the game state, the real-time loop (game minutes per frame),
// navigation, modals, quiet toasts, settings and saving. DESIGN.md §3.4 and §6.

import { muteKey } from './qol';
import { deliveryCardFor } from './modals/deliveryCard';
import type { DistressId } from '../engine/finance/distress';
import { startTransition, useEffect, useState, useSyncExternalStore } from 'react';
import { clearPause, takePause, type PauseReason } from '../engine/core/pause';
import { addItem, CREW_REASONS, holdFromSave, holdToSave, pauseKeys, pendingItems, subjectsOf, topReason, type Hold } from './autoResume';
import { pausingRuleKeys } from '../engine/ops/heads';
import { CLOCK_STEP, dayStart, type GameSpeed, minutesPerMs, monthKey, SPEEDS } from '../engine/core/time';
import { safe } from './map/safe';
import type { CabinLayout, RatingFamily } from '../data/acmiTypes';
import type { ActionResult, ApprovalId, Archetype, CrewFix, GameState, Message, PaintKind, ProblemRef, Ref, RestRefitId, Role } from '../engine/core/types';
import { HINTS, type TermId } from '../data/glossary';
import { problemFor } from '../engine/problems';
import { acceptOffer, callReplyMin, counterOffer, declineOffer, feasibilityAll, generateOffer } from '../engine/contracts';
import { schedule } from '../engine/core/queue';
import { DAY } from '../engine/core/time';
import { pushDecision } from '../engine/core/messages';
import type { ClientLevel } from '../engine/contracts';
import type { WorldEventKind } from '../engine/core/types';
import { devCrisisNow, devFair, devLead, devTender, devTenderBoard, devWideTender, type CrisisKind, type WideTenderKind } from '../engine/commercial';
import { devDeportation, devDryLease, devEvacuation, devFarRoute, devHajj, devLevel, devMixedCrew, devRivalBid, devWorldEvent, devWorldTour } from '../engine/dev';
import { devTourStopClosed } from '../engine/ops/tourStop';
import { demoFlights, devAddType, devCrewShortage, devExtension, devFleet, devGrantApproval, devMarketOffer, devRestPlan, devRestSeats, devSaleReady, devShortCruise, devSplit, devStandby } from '../engine/dev';
import { dropTargets, moveDuty, publishedTo, resignNow, type DropTarget, type MoveScope } from '../engine/crew';
import { acquireAircraft, headsView, headView, withdrawHandled } from '../engine/ops';
import { addTechRepsToInduction, cashToSign, meetConditions, signLease, walkAway } from '../engine/leasing';
import type { ProblemAction } from '../engine/problems/types';
import { money } from './format';
import { createGame, type NewGameOptions } from '../engine/newGame';
import { autosaveSlot, metaFor, MONTH_SLOT, saveToSlot, serialize, type SaveMeta } from '../engine/save';
import { hasIdb, monthBackupMeta, writeIdbSave } from './idbSaves';
import { createScenario, scenarioOutcome } from '../engine/scenario';
import { advanceTo, settle } from '../engine/sim';
import { fileCrewAlarms, fileSelfChecks } from './selfCheckFiler';
import { guarded, previewCopy, restoreState } from '../engine/crew/atomic';
import { asStep, touchUi } from '../engine/core/uiRev';
import { prepareAsyncSave, saveTextAsync, supersedeAsyncSave } from './asyncSave';
import { autoplay } from './devPlay';
import { type Ambience, sound, type SoundEvent } from './sound';
import { activeTheme, applyTheme, type Theme, type ThemePref } from './theme';
import { deviceNow, type DevicePref, onDeviceChange, setDevicePrefs, type UiSizePref } from './device';
import { cue, takeCueEvents, takeCues, type CueEvent } from '../engine/core/cues';
import { pushStack, resumeAfterPause, resumeMs, toastMs, toastsFreeze, TOAST_MS as TOAST_TONE_MS } from './toastLogic';
import { addToLog, catOfCue, catOfMessage, dayLine, dietFrom, dietPick, keyOf, needsYou, solvedWord, soundKindOf, TAG_MIN, toneOfCue, trophyCue, type LogCat, type LogEntry, type LogTone, type Need, type Solved, type SoundDiet, type SoundKind } from './opsLog';
import type { HeadId } from '../engine/core/types';
import { devAchievement, devCrewHours, devJumbo, devPeak, devPosition, devRestAtDeparture, devRoster, devSlipOffer, devUnlockHead } from '../engine/dev';
import type { OohLimit, Pace } from '../engine/core/types';
import { setPace } from '../engine/ops/director';
import { devDisruption } from '../engine/ops/disrupt';
import { CURFEWS } from '../data/opsData';
import { inspect, rampFindings } from '../engine/ops/ramp';
import { devAudit } from '../engine/ops/audit';
import { catalogueFor } from '../engine/network/custom';
import { devLaunchRoute } from '../engine/network/launch';
import { DEFAULT_KEYS, keymapFrom, type KeyMap } from './keymap';
import { ghostOut, topDialog } from './motion';

export type { GameSpeed } from '../engine/core/time';
export type AppScreen = 'loading' | 'title' | 'newgame' | 'game' | /** v0.12 */ 'scenarios';
export type Tab = 'map' | /** v0.27.4 the operations and maintenance control centres */ 'ops' | 'contracts' | /** v0.23.1 scheduled routes, their own screen (was Contracts › Network) */ 'network' | 'schedule' | 'crew' | 'fleet' | 'finance' | 'company' | 'inbox';

/** v0.14.1 (merge) game minutes between the frame loop's fallback copies. */
// v0.30.5 (perf) once a game day (was 6 h): a big airline's copy takes ~30 ms, a hitch every 4 s at 4x.
const FRAME_SNAP_MIN = 24 * 60;
/** v0.30.5 (perf) engine time per frame before the step ends at the next game minute, and the most the clock may fall behind. */
const FRAME_ENGINE_MS = 10;
const CATCH_UP_MIN = 30;
/** v0.19 (perf) the longest a Map gesture holds back the clock's hourly refresh (ms). */
const GESTURE_HOLD_MS = 2500;

export const SPEED_LABEL: Record<GameSpeed, string> = { 1: '1×', 2: '2×', 4: '4×' };

export interface Settings {
  sound: boolean;
  volume: number;
  autosave: boolean;
  /** Which engine pause requests actually stop the clock. */
  autoPause: Record<PauseReason, boolean>;
  mapAnimations: boolean;
  /** v0.15 Display › Map tilt: a gentle perspective tilt when the map is zoomed in close (off with reduced motion). */
  mapTilt: boolean;
  /** Extra empty band above the top bar (px) — iPadOS 26 frosts the top edge of home-screen web apps. */
  topGap: 'auto' | 0 | 16 | 28 | 40;
  toasts: boolean;
  /** v0.7: new aircraft market offers show in the Inbox with a quiet toast (off: hidden, never pause). */
  marketAlerts: boolean;
  /** The newest "What's new" version the player has dismissed ('' = never). */
  seenWhatsNew: string;
  /** v0.7.1: kinds of problem whose first-time hint the player dismissed with 'Don't show again'. */
  hintsSeen: string[];
  /** v0.9 §S.5 sound categories (master = `sound`, `volume`); ambience stays off unless chosen. */
  soundCats: { alerts: boolean; chimes: boolean; flights: boolean; ui: boolean };
  ambience: Ambience;
  /** v0.9.1 calm background music: on by default at a low volume (its own switch and volume; ambience stays apart). */
  music: boolean;
  musicVolume: number;
  /** v0.9 §14.2 screens whose first-time hint the player switched off ('Don't show again'). */
  screenHintsSeen: string[];
  /** v0.12 screens whose hint has been seen once: it folds into the screen's '?' button. */
  screenHintsFolded: string[];
  /** v0.9 §X: '' until the one-time What's new catch-up (v0.9 + v0.8 + v0.7.4) has been shown, then 'v0.9'. */
  whatsNewCatchUp: string;
  /** v0.11 Appearance: Light, Dark or follow the device. New installs: 'system'; players from before: 'dark' (their look). */
  theme: ThemePref;
  /** v0.11 Gameplay → Pace: how long the quiet spells between busy ones are (the engine's event director). */
  pace: Pace;
  /** v0.12 Display › Device: 'auto' detects the iPhone, iPad or computer (ui/device.ts); the others override it. */
  device: DevicePref;
  /** v0.12 Display › Size: Smaller / Normal / Larger; 'auto' is Larger on a big computer screen, Normal elsewhere. */
  uiSize: UiSizePref;
  /** v0.12 Scenarios: the best result on this device per scenario id (stars, the goal's value, when). */
  scenarioBest: Record<string, ScenarioBest>;
  /** v0.15 Display › 3D globe: the Map's globe button (off: hidden, the flat map only). */
  globe: boolean;
  /** v0.15 the Map shows the 3D globe (the player's last choice; the flat map is the default). */
  globeView: boolean;
  /** v0.15 the globe turns slowly by itself after a few idle seconds. */
  globeSpin: boolean;
  /** v0.24.1 Settings › Key bindings: the key of every shortcut on this device (keymap.ts). */
  keys: KeyMap;
  /** v0.27.7 the sound diet: one sound per kind of event (opsLog.ts). */
  diet: SoundDiet;
  /** v0.27.7 the Ops log open on the right (its own column) or folded to its strip. */
  opsLogOpen: boolean;
  /** v0.30.9 pinned screens, contracts and aircraft (the favourites bar). */
  favs: Fav[];
  /** v0.30.9 practice mode: every auto-pause on, a tip on each decision. */
  practice: boolean;
  /** v0.30.9 the morning brief card when a game opens. */
  brief: boolean;
  /** v0.30.9 message kinds muted from the message itself (no pause, no sound; still in the Inbox). */
  muted: string[];
  /** v0.30.9 the Schedule's filter on this device (contract, client or base; '' = all). */
  schedFilter: { kind: 'all' | 'contract' | 'client' | 'base'; id: string };
}

/** v0.30.9 a pinned item on the favourites bar. */
export interface Fav { kind: 'tab' | 'contract' | 'aircraft' | 'route'; id: string; label: string }

export interface ScenarioBest { stars: number; value: number; at: number }

const DEFAULT_SETTINGS: Settings = {
  sound: true,
  volume: 0.6,
  autosave: true,
  autoPause: { decision: true, urgentOffer: true, aog: true, monthEnd: false, contractStart: false, crewShortage: true, marketOffer: false, crewHours: true, rule: true, network: true },
  mapAnimations: true,
  mapTilt: true,
  topGap: 'auto',
  toasts: true,
  marketAlerts: true,
  seenWhatsNew: '',
  hintsSeen: [],
  soundCats: { alerts: true, chimes: true, flights: false, ui: true },
  ambience: 'off',
  music: true,
  musicVolume: 0.35,
  screenHintsSeen: [],
  screenHintsFolded: [],
  whatsNewCatchUp: '',
  theme: 'dark',
  pace: 'normal',
  device: 'auto',
  uiSize: 'auto',
  scenarioBest: {},
  globe: true,
  globeView: false,
  globeSpin: false,
  keys: { ...DEFAULT_KEYS },
  diet: dietFrom(undefined),
  opsLogOpen: false,
  favs: [],
  practice: false,
  brief: true,
  muted: [],
  schedFilter: { kind: 'all', id: '' },
};

export interface Nav {
  tab: Tab;
  /** Selected entity (map panel, detail views). */
  sel?: Ref;
  /** Screen-specific sub-view, e.g. Contracts 'market' | 'active'. */
  view?: string;
}

export type ModalSpec =
  | { kind: 'menu' }
  /** v0.16.1 the list of bug reports (the form opens from the corner button, ui/BugCorner.tsx). */
  | { kind: 'bugReports' }
  /** v0.12 a scenario's goals in full. */
  | { kind: 'scenario' }
  | { kind: 'saves'; mode: 'save' | 'load' }
  | { kind: 'settings' }
  /** Offer review / accept / counter flow (B5). */
  | { kind: 'offer'; offerId: string; neg?: boolean }
  /** v0.24 a signed contract read back (Contracts › Active). */
  | { kind: 'contract'; contractId: string }
  | { kind: 'confirm'; title: string; body: string; confirm: string; /** v0.25 the back-out button's words (default 'Cancel') */ keep?: string; danger?: boolean; onConfirm: () => void }
  /** B5: a decision opened from the Inbox (closable); hire, training and check planning dialogs. */
  | { kind: 'decision'; decisionId: string }
  | { kind: 'hire'; role?: Role; family?: RatingFamily; base?: string; /** Peak-staffing round: prefilled from the busy-month heads-up. */ count?: number }
  /** v0.7.4 Crew planning round-up: hire the crew that complete `target` sets of a family. */
  | { kind: 'roundUp'; family: RatingFamily; target: number }
  | { kind: 'train'; crewId: string }
  /** v0.18 a person's own sheet: the monthly roster first, then their totals and essentials; `back` = the dialog it was opened from. */
  | { kind: 'person'; crewId: string; back?: ModalSpec }
  /** Records round: crew of the month, pick one of the nominees (engine/crew/crewMonth.ts). */
  | { kind: 'crewMonth' }
  | { kind: 'check'; aircraftId: string; checkKind?: 'A' | 'C'; replace?: string; /** v0.7.3 tick the crew rest add-on */ restFit?: 'fcrc' | 'overhead'; /** v0.7.3 back to the refit modal's crew rest section */ backToRefit?: boolean; /** v0.7.2.2 from an idle gap: the slot to offer first (A: start and airport; C: windows from `after` at this hub). */ suggest?: { start: number; at: string }; after?: number }
  /** B5: Schedule detail sheet for the blocks near a tap (flights, maintenance) or an idle gap. */
  | { kind: 'sheet'; refs: Ref[]; idle?: { aircraftId: string; from: number; to: number; at: string } }
  /** Manual roster adjustment for a duty's trip (duty id or flight id). */
  | { kind: 'duty'; id: string }
  /** Hand legs of a contract to a rival operator. */
  | { kind: 'subcharter'; contractId: string; flightId?: string; /** v0.8 the rival to pre-select */ rivalId?: string;
      /** v0.12 sub-lease: these trips' legs (offer dialog, trip move, flight sheet), and the dialog to come back to */ flightIds?: string[]; back?: ModalSpec }
  /** v0.5.1 livery editor: the company livery or one aircraft's (Company · All white · Custom). */
  | { kind: 'livery'; target: 'company' | { aircraftId: string } }
  /** v0.6: bulk type-rating conversion for the selected crew; the classes list (cancel per class / member). */
  | { kind: 'convert'; crewIds: string[]; family?: RatingFamily; onBooked?: () => void; advice?: { from: RatingFamily; role: Role; n: number } }
  | { kind: 'classes' }
  /** v0.28.4 Move crew to another type in one step (Crew › People header, a crew-needed meter: its type and rank). */
  | { kind: 'moveCrew'; hint?: { family: RatingFamily; role: Role } }
  /** Careers round: the seniority list and the Upgrade dialog (ui/modals/CareersModal.tsx). */
  | { kind: 'careers'; group?: 'pilot' | 'cabin'; family?: RatingFamily }
  | { kind: 'upgrade'; group?: 'pilot' | 'cabin'; family?: RatingFamily; picks?: string[] }
  /** Cadet academy, crew bases and the crew tuning panel (Crew › People header). */
  | { kind: 'cadets' }
  | { kind: 'crewBases' }
  | { kind: 'crewTune' }
  /** v0.23 the class planner (Crew › Planning › Plan classes) and Remove type rating for cabin crew (ui/modals/ClassPlanModal.tsx). */
  | { kind: 'classPlan'; family?: RatingFamily; group?: 'cabin' | 'pilot'; crewIds?: string[]; onBooked?: () => void }
  /** v0.27.2 Category C airport training for many captains at once. */
  | { kind: 'airportQual'; code?: string; family?: RatingFamily; crewIds?: string[]; back?: ModalSpec }
  | { kind: 'removeRating'; crewIds: string[]; family?: RatingFamily; back?: ModalSpec; onDone?: () => void }
  /** v0.7: sign a market offer; cabin refit; lease extend/return; an approval on the ladder; the ladder-step celebration. */
  | { kind: 'acquire'; offerId: string }
  /** v0.17 the aircraft market (UPDATE-0.17.md §N.3): ask lessors; the letter of intent; add a type to the AOC; short-term aircraft. */
  | { kind: 'rfp'; typeId?: string }
  | { kind: 'loi'; offerId: string }
  | { kind: 'aoc'; family?: RatingFamily }
  | { kind: 'spot'; family?: RatingFamily }
  | { kind: 'refit'; aircraftId: string; layout?: CabinLayout; /** back to this offer when done */ offerId?: string; /** v0.7.2 open on crew rest seats */ rest?: boolean; /** v0.7.3 open on the crew rest section, this option picked */ section?: 'rest'; restOption?: RestRefitId; /** v0.7.2.2 from an idle gap: windows from this time */ after?: number }
  | { kind: 'lease'; aircraftId: string; /** v0.7.2 'early': the early-return tab */ tab?: 'renew' | 'early' }
  /** v0.7.2: sell an owned aircraft (quote, blockers, confirm; cancel an agreed sale). */
  | { kind: 'sell'; aircraftId: string }
  /** v0.26 re-register an aircraft (a new mark, its cost and night in the hangar; a booked one). */
  | { kind: 'rereg'; aircraftId: string }
  /** v0.16 finance: borrow against an aircraft, sell and lease it back, sell an invoice, open the credit line (ui/modals/FinanceModals.tsx). */
  | { kind: 'financing'; what: 'loan' | 'leaseback' | 'factor' | 'credit'; id?: string }
  /** v0.16.3 one way out of debt (Finance › Get out of debt; ui/modals/FinanceModals.tsx DistressModal). */
  | { kind: 'distress'; id: DistressId }
  | { kind: 'approval'; id: ApprovalId }
  | { kind: 'ladderStep'; messageId: string }
  | { kind: 'whatsNew'; /** v0.8 fix pack: every version (Settings), not just the unseen ones. */ all?: boolean }
  /** v0.7.1: Crew Control for a flight (a fix pre-expanded); the four-line card of a problem (hint: first-time story); the glossary. */
  | { kind: 'crewControl'; flightId: string; fix?: CrewFix }
  | { kind: 'problem'; subject: ProblemRef; hint?: boolean }
  | { kind: 'glossary'; term?: TermId }
  /** v0.7.2.1 trip swap: confirm moving the trip of a flight to another aircraft (money before / after). */
  /** v0.23.3 position an aircraft from an idle stretch on the Schedule (`from`: the stretch's start). */
  | { kind: 'position'; aircraftId: string; from: number }
  | { kind: 'tripMove'; flightId: string; targetId: string; /** v0.9.1 the dialog to come back to (the offer's schedule portal) */ back?: ModalSpec }
  /** v0.7.2.2 check planning: confirm moving a booked A/C-check or refit along its aircraft's timeline. */
  | { kind: 'maintMove'; maintId: string; start: number }
  /** v0.8 World: a client's relationship, a rival operator, the market outlook, a world event. */
  | { kind: 'client'; clientId: string }
  | { kind: 'rival'; rivalId: string }
  | { kind: 'outlook' }
  | { kind: 'worldEvent'; eventId: string }
  /** v0.9 §5.4 the celebration card of a department head just earned (`ids`: several earned at once, e.g. an old save). */
  | { kind: 'headUnlocked'; id: HeadId; ids?: HeadId[] }
  /** v0.9.1 a client's answer to our counter-offer, wherever the player is (Accept / Decline as it applies). */
  | { kind: 'counterReply'; offerId?: string; contractId?: string; title: string; body: string }
  /** v0.10.2 an urgent, high-paying offer phones in (it rings while shown). */
  | { kind: 'offerCall'; offerId: string; /** v0.14 the aircraft picked on the call; set when coming back to it (no second ring) */ aircraftId?: string }
  /** v0.9.1 an aircraft handed over: the celebration card, then 'Follow the delivery flight?'. */
  | { kind: 'delivered'; aircraftId: string }
  /** v0.23.1 a route study done or a route launched (its pop-up). */
  | { kind: 'routeNews'; routeId: string; what: 'study' | 'launched'; title: string; body: string }
  /** v0.14 a tender's bid form (Contracts › Tenders). */
  | { kind: 'tender'; tenderId: string }
  | { kind: 'followDelivery'; aircraftId: string }
  /** v0.15 the welcome card of a new game (once, at the start; never on a load). */
  | { kind: 'welcome' }
  /** v0.19 scheduled routes (ui/screens/network, a lazy chunk): the route page, the launch wizard, moving a rotation. */
  | { kind: 'route'; routeId: string; tab?: 'overview' | 'timetable' | 'sales' | 'costs' }
  | { kind: 'routeLaunch'; routeId?: string; marketId?: string }
  /** v0.19.2 build a route to any destination (Network › Build your own route). */
  | { kind: 'routeBuild'; from?: string; to?: string }
  | { kind: 'rotationMove'; rotId: string; delta: number; back?: ModalSpec }
  /** v0.24.1 suspend, resume, wind down or close a route (the confirm with its money). */
  | { kind: 'routeAction'; routeId: string; action: 'suspend' | 'resume' | 'windDown' | 'close'; back?: ModalSpec }
  /** v0.26 the route edit sheet: every change to a live route, its forecast and one confirm. */
  | { kind: 'routeEdit'; routeId: string; back?: ModalSpec }
  /** v0.24.1 Settings › Key bindings on its own (the '?' key). */
  | { kind: 'keys' }
  /** v0.27.7 the Ops log full screen (a phone). */
  | { kind: 'opsLog' }
  /** v0.30.9 quality of life: search (⌘K), the morning brief, two offers side by side, a leg at a glance. */
  | { kind: 'search' }
  | { kind: 'brief' }
  | { kind: 'compare'; offerIds: string[] }
  | { kind: 'leg'; flightId: string };

export interface Toast {
  id: number;
  /** v0.9 'achievement': the calm trophy toast (§14.1). */
  kind: 'good' | 'bad' | 'warn' | 'info' | 'achievement';
  title: string;
  body?: string;
  leaving?: boolean;
  /** v0.12.1 stays until closed (an urgent alarm); held while hovered or touched; what a tap opens. */
  sticky?: boolean;
  held?: boolean;
  ref?: Ref;
  msgId?: string;
}

/** v0.12.1 what a toast may carry besides its words. */
export interface ToastExtra { sticky?: boolean; ref?: Ref; msgId?: string; /** v0.27.7 the Ops log's filter and live problem */ cat?: LogCat; key?: string; tone?: LogTone }

const SETTINGS_KEY = 'contrail-acmi:settings';
/** v0.9.1 how long a toast stays; v0.12.1 by tone (toastLogic.ts: news 8 s, warnings 15 s, alarms until closed). */
export const TOAST_MS = TOAST_TONE_MS.info;

/**
 * The dialog a new one opens over and returns to when it closes (null: none). v0.7.1 the glossary over any dialog;
 * v0.25 Key bindings and What's new over Settings or the menu (they were opened from there); the cancel confirm and
 * the sub-charter dialog over the contract sheet (backing out returns to the sheet). Pure.
 */
export function modalUnder(next: Pick<ModalSpec, 'kind'>, cur: ModalSpec | null): ModalSpec | null {
  if (!cur) return null;
  if (next.kind === 'glossary') return cur.kind !== 'glossary' ? cur : null;
  if ((next.kind === 'keys' || next.kind === 'whatsNew') && (cur.kind === 'settings' || cur.kind === 'menu')) return cur;
  if ((next.kind === 'confirm' || next.kind === 'subcharter') && cur.kind === 'contract') return cur;
  return null;
}

/** v0.9.1 a cue's toast colour: its tone (an achievement and a ladder step get the trophy toast). */
export function cueToastKind(e: Pick<CueEvent, 'cue' | 'tone'>): Toast['kind'] {
  if (e.cue === 'achievement' || e.cue === 'ladder' || e.cue === 'headUnlocked' || e.cue === 'delivered') return 'achievement';
  if (e.cue === 'crewShortage' || e.cue === 'crewOutOfHours') return 'bad';
  return e.tone === 'bad' ? 'bad' : e.tone === 'warn' ? 'warn' : e.tone === 'good' ? 'good' : 'info';
}

/** Pushes the shell below the band iPadOS 26 blurs at the top of web apps ('auto' = 28 px when installed). */
export function applyTopGap(s: Pick<Settings, 'topGap'>) {
  try {
    const nav = navigator as Navigator & { standalone?: boolean };
    const installed = nav.standalone === true || matchMedia('(display-mode: standalone)').matches;
    // v0.12 only the iPad frosts that band: an iPhone on its side or an installed app on a computer has none.
    const px = s.topGap === 'auto' ? (installed && deviceNow().kind === 'ipad' ? 28 : 0) : s.topGap;
    document.documentElement.style.setProperty('--top-gap', `${px}px`);
  } catch {
    // no DOM (tests)
  }
}

/** Stored settings (an older version's included) with every missing field at its default. Pure. */
export function settingsFrom(s: Partial<Settings>): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS, ...s, autoPause: { ...DEFAULT_SETTINGS.autoPause, ...s.autoPause }, soundCats: { ...DEFAULT_SETTINGS.soundCats, ...s.soundCats } };
  // v0.9.1 settings saved before the music: on, at its low default.
  out.music ??= DEFAULT_SETTINGS.music;
  out.musicVolume ??= DEFAULT_SETTINGS.musicVolume;
  // v0.12 settings saved before folded hints: none folded yet.
  out.screenHintsFolded ??= [];
  // v0.11 settings saved before themes: the dark look they have played with.
  // v0.27.7 dark only: a stored Light or System choice shows dark.
  out.theme = 'dark';
  // v0.11 settings saved before Pace: Normal.
  if (s.pace !== 'calm' && s.pace !== 'normal' && s.pace !== 'busy') out.pace = 'normal';
  // v0.12 settings saved before devices: detect the device, size from the screen.
  out.device ??= DEFAULT_SETTINGS.device;
  out.uiSize ??= DEFAULT_SETTINGS.uiSize;
  // v0.12 settings saved before Scenarios: no results yet.
  out.scenarioBest = out.scenarioBest && typeof out.scenarioBest === 'object' ? { ...out.scenarioBest } : {};
  if (!(['auto', 'iphone', 'ipad', 'computer'] as const).includes(out.device)) out.device = 'auto';
  if (!(['auto', 'small', 'normal', 'large'] as const).includes(out.uiSize)) out.uiSize = 'auto';
  // v0.15 settings saved before the globe: its button shown, the flat map on, no idle spin.
  if (typeof out.globe !== 'boolean') out.globe = DEFAULT_SETTINGS.globe;
  if (typeof out.globeView !== 'boolean') out.globeView = DEFAULT_SETTINGS.globeView;
  if (typeof out.globeSpin !== 'boolean') out.globeSpin = DEFAULT_SETTINGS.globeSpin;
  // v0.24.1 settings saved before key bindings: the defaults (and any stored map checked: every action, no key twice).
  out.keys = keymapFrom(s.keys);
  // v0.27.7 settings saved before the Ops log: the default sound diet, the log folded.
  out.diet = dietFrom(s.diet);
  if (typeof out.opsLogOpen !== 'boolean') out.opsLogOpen = false;
  // v0.30.9 settings saved before the QoL round: no favourites, practice off, the brief on, nothing muted.
  out.favs = Array.isArray(out.favs) ? out.favs.filter((f) => f && typeof f.id === 'string').slice(0, 12) : [];
  if (typeof out.practice !== 'boolean') out.practice = false;
  if (typeof out.brief !== 'boolean') out.brief = true;
  out.muted = Array.isArray(out.muted) ? out.muted.filter((x) => typeof x === 'string') : [];
  if (!out.schedFilter || typeof out.schedFilter.id !== 'string') out.schedFilter = { kind: 'all', id: '' };
  return out;
}

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return settingsFrom(JSON.parse(raw) as Partial<Settings>);
  } catch {
    // storage unavailable
  }
  return { ...DEFAULT_SETTINGS, autoPause: { ...DEFAULT_SETTINGS.autoPause }, soundCats: { ...DEFAULT_SETTINGS.soundCats }, diet: dietFrom(undefined), theme: 'dark' };
}

class GameStore {
  screen: AppScreen = 'loading';
  game: GameState | null = null;
  speed: GameSpeed = 1;
  paused = true;
  /** Why the clock last stopped by itself (shown in the speed control tooltip). */
  pauseReason: PauseReason | null = null;
  /** v0.15 the game's own pause (autoResume.ts): the speed to go back to and the reasons still waiting; null = none. */
  hold: Hold | null = null;
  /** v0.15 watch-desk subjects already seen (a rule's pause is about the new ones). */
  private rulesSeen = new Set<string>();
  nav: Nav = { tab: 'map' };
  modal: ModalSpec | null = null;
  /** v0.7.1: the dialog the glossary opened over (a Term's 'Glossary ›'); it comes back when the glossary closes. */
  private modalBelow: ModalSpec | null = null;
  /** v0.6: a roster-board drag in progress holds the clock like a modal (no render; the speed control stays as set). */
  holdTime = false;
  /**
   * v0.19 (perf) a pan, pinch or fling on the Map (flat or globe) since this time (0: none): the clock keeps running and
   * the map's own loops keep the aircraft moving, but the hourly re-render of the screens waits for the gesture's end
   * (at most GESTURE_HOLD_MS), so a drag is never cut by a whole-screen render.
   */
  private gestureAt = 0;
  private gestureEmit = false;
  /** v0.27.7 pop-ups only outside a game (the title screen); in a game everything goes to the Ops log. */
  toasts: Toast[] = [];
  /** v0.27.7 the Ops log: every event, newest first (UI state only, never saved). */
  log: LogEntry[] = [];
  /** The newest log line the player has seen (the strip's unread count). */
  logSeen = 0;
  /** v0.27.7 what needs the player right now (live), and problems solved a moment ago (their map tags). */
  needs: Need[] = [];
  solved: Solved[] = [];
  private needsAt = -1;
  private needsDirty = true;
  /** The day being counted for its day line (the cash at its start when the session saw that start). */
  private dayMark: { day: number; cash: number; whole: boolean } | null = null;
  /** Wall-clock time each sound kind last played (the 2-minute gap). */
  private dietLast: Partial<Record<SoundKind, number>> = {};
  private logId = 0;
  /** v0.12.1 running timers: when each toast goes, or how long it has left while held. */
  private toastTimers = new Map<number, { timer?: ReturnType<typeof setTimeout>; due: number; left: number }>();
  /** v0.24 the toasts' clocks are stopped while the game is paused (they stay on screen; resumed, they carry on). */
  private toastsFrozen = false;
  settings: Settings = loadSettings();
  /** v0.11 the colour theme on screen (Settings › Appearance; 'system' follows the device live). */
  theme: Theme = applyTheme(this.settings.theme, () => this.onSystemTheme());
  version = 0;
  clockVersion = 0;
  /** Continuous game time (fractional minutes) for smooth plane motion; g.now is its integer part. */
  exact = 0;
  /** Decision ids the player set aside with 'Look first'; the modal stays shut until the list changes. */
  decisionDeferred: string | null = null;
  /** Game time of the last completed autosave write (-1: none this session). */
  savedNow = -1;
  /** g.now + player edit count at the last completed autosave; unchanged state is not written twice. */
  private savedMark = '';
  private edits = 0;

  private listeners = new Set<() => void>();
  private clockListeners = new Set<() => void>();
  private raf = 0;
  private last = 0;
  private toastId = 0;
  private lastMsgId: string | null = null;
  private clockLabel = -1;
  /** v0.7: ladder-step celebrations and v0.7.1 first-time hints waiting for the modal slot; ids / kinds already shown (not saved). */
  private ladderQueue: ({ ladder: string } | { hint: ProblemRef } | { head: HeadId[] } | { pop: ModalSpec })[] = [];
  /** v0.9.1 messages a cue already toasted (surfaceMessages skips them). */
  private cueToasted = new Set<string>();
  private ladderSeen = new Set<string>();
  private hintShown = new Set<string>();
  /** v0.12 aircraft whose welcome card this session already queued (once per delivery). */
  private welcomed = new Set<string>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  subscribeClock = (fn: () => void) => {
    this.clockListeners.add(fn);
    return () => this.clockListeners.delete(fn);
  };
  getVersion = () => this.version;
  getClockVersion = () => this.clockVersion;

  emit() {
    this.gestureEmit = false;
    // v0.9 §S.1: the engine's sound cues since the last look (advance, actions, dev scenes) go to the sound set.
    this.drainCues();
    this.refreshNeeds();
    // v0.15 whatever path answered it (the card, the Inbox, Crew Control, operations), the hold sees it here.
    this.reviewHold();
    this.syncToastClock();
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /**
   * v0.24 (the player: "pausing the game should freeze the current notifications") paused, the toasts in the lower
   * right keep what they had left and stay; resumed, they carry on from there and go as usual.
   */
  private syncToastClock() {
    const freeze = toastsFreeze(!!this.game, this.paused, !!this.game?.gameOver);
    if (freeze === this.toastsFrozen) return;
    this.toastsFrozen = freeze;
    const now = Date.now();
    for (const [id, x] of [...this.toastTimers]) {
      if (freeze) {
        if (!x.timer) continue;
        clearTimeout(x.timer);
        this.toastTimers.set(id, { due: 0, left: Math.max(0, x.due - now) });
      } else if (!this.toasts.find((t) => t.id === id && !t.leaving)?.held) this.armToast(id, resumeAfterPause(x.left));
    }
  }

  /**
   * v0.9.1 (§S.6) every chime says what it is for. v0.27.7 no pop-ups: every cue goes to the Ops log (the top bar's
   * board shows the newest) and the whole batch makes at most one sound, by the sound diet (opsLog.ts dietPick).
   * A counter-offer reply, a delivery, network news and a phone call still open their own cards.
   */
  private drainCues(): number {
    let shown = 0;
    const kinds: SoundKind[] = [];
    for (const e of takeCueEvents()) {
      const body = e.body ? (e.body.length > 160 ? e.body.slice(0, 157) + '…' : e.body) : undefined;
      const logIt = () => {
        if (e.msgId) this.cueToasted.add(e.msgId);
        this.logEvent({ tone: toneOfCue(e), cat: this.catOf(e), trophy: trophyCue(e.cue), title: e.title, body, ref: e.ref, msgId: e.msgId, key: keyOf(e.cue, e.ref) });
        shown++;
      };
      if (e.cue === 'counterReply' && (e.ref?.kind === 'offer' || e.ref?.kind === 'contract')) {
        this.queuePop({ kind: 'counterReply', ...(e.ref.kind === 'offer' ? { offerId: e.ref.id } : { contractId: e.ref.id }), title: e.title, body: e.body ?? '' }, true);
      }
      // v0.23.1 network news: its pop-up is the note; the clock stops by the engine's 'network' pause (Settings).
      if ((e.cue === 'routeStudy' || e.cue === 'routeLaunched') && e.ref?.kind === 'route' && this.game?.network?.routes[e.ref.id]) {
        this.queuePop({ kind: 'routeNews', routeId: e.ref.id, what: e.cue === 'routeStudy' ? 'study' : 'launched', title: e.title, body: e.body ?? '' }, true);
        // v0.27.1 the clock stops as the pop-up comes, not a few frames later.
        if (this.settings.autoPause.network) this.autoPause('network');
        logIt();
        kinds.push(soundKindOf(e.cue));
        continue;
      }
      // v0.12 the welcome card: once per handover (its chime rings when the card opens, flushLadder).
      if (e.cue === 'delivered') {
        const id = this.game ? deliveryCardFor(this.game, e, this.welcomed) : null;
        if (id) {
          this.welcomed.add(id);
          this.queuePop({ kind: 'delivered', aircraftId: id }, true);
          logIt();
          continue;
        }
      }
      // v0.10.2 a phone call: the clock stops whatever the auto-pause settings say; its pop-up rings (CallModal).
      if (e.cue === 'offerCall' && e.ref?.kind === 'offer') {
        this.queuePop({ kind: 'offerCall', offerId: e.ref.id }, true);
        this.autoPause('urgentOffer', [e.ref.id]);
        logIt();
        continue;
      }
      // v0.27.8 routine departures and landings stay out of the log (too many): the day line counts them.
      if (e.cue === 'flightDep' || e.cue === 'flightArr') {
        if (e.msgId) this.cueToasted.add(e.msgId);
      } else logIt();
      kinds.push(soundKindOf(e.cue));
    }
    this.playDiet(kinds);
    if (this.ladderQueue.length && !this.modal) this.flushLadder();
    return shown;
  }

  /** v0.27.7 the one sound a batch of events makes (the sound diet: urgent always, the rest by its rules). */
  private playDiet(kinds: SoundKind[]) {
    if (!kinds.length) return;
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const pick = dietPick(kinds, this.settings.diet, this.dietLast, now, this.speed === SPEEDS[SPEEDS.length - 1] && !this.paused);
    if (!pick) return;
    this.dietLast[pick.kind] = now;
    sound.play(pick.id);
  }

  /** v0.27.7 a line in the Ops log (the board flips to it). */
  private logEvent(e: Omit<LogEntry, 'id' | 'at' | 'n'>) {
    if (!e.title?.trim()) return;
    this.log = addToLog(this.log, { ...e, id: ++this.logId, at: this.game?.now ?? 0, n: 1 });
    if (e.key) this.needsDirty = true;
    // The log open on the right is being read: nothing in it is unread.
    if (this.settings.opsLogOpen && this.log[0]) this.logSeen = this.log[0].id;
  }

  /**
   * v0.27.7 what needs the player now (every 5 game minutes, and after anything that may change it). A problem that
   * leaves the list was solved: its log lines cross out and its aircraft gets a green tag for a while. Each new day
   * adds the day line (legs, on time, cash) for the one before.
   */
  private refreshNeeds() {
    const g = this.game;
    if (!g) return;
    const day = dayStart(g.now);
    if (this.dayMark && day > this.dayMark.day) {
      const prev = this.dayMark;
      const line = dayLine(g, day - DAY, prev.whole && day - prev.day === DAY ? g.company.cash - prev.cash : undefined);
      this.log = addToLog(this.log, { id: ++this.logId, tone: 'dim', cat: 'other', title: '', at: day, n: 1, day: line });
      this.dayMark = { day, cash: g.company.cash, whole: true };
    } else if (!this.dayMark) this.dayMark = { day, cash: g.company.cash, whole: g.now === day };
    if (!this.needsDirty && this.needsAt >= 0 && Math.abs(g.now - this.needsAt) < 5) return;
    this.needsDirty = false;
    this.needsAt = g.now;
    const fresh = safe(() => needsYou(g), this.needs);
    const keys = new Set(fresh.map((n) => n.key));
    for (const n of this.needs) {
      if (keys.has(n.key)) continue;
      this.solved = [{ key: n.key, word: solvedWord(g, n.key), aircraftId: n.aircraftId, at: g.now }, ...this.solved.filter((x) => x.key !== n.key && g.now - x.at <= TAG_MIN)].slice(0, 40);
    }
    this.needs = fresh;
  }

  /** v0.27.7 opens or folds the Ops log (its own column on the right; the strip when folded). */
  setLogOpen(open: boolean) {
    // v0.27.9 the open log slides out to the right as its column folds (motion.ts).
    if (!open && this.settings.opsLogOpen && typeof document !== 'undefined') ghostOut(document.querySelector('.oplog.open'), 'log');
    if (open && this.log[0]) this.logSeen = this.log[0].id;
    this.setSettings({ opsLogOpen: open });
  }

  /** v0.27.7 the log has been looked at (the phone's full-screen log). */
  markLogSeen() {
    if (this.log[0] && this.logSeen !== this.log[0].id) {
      this.logSeen = this.log[0].id;
      this.emit();
    }
  }

  /** v0.9.1 a pop-up waits its turn behind an open dialog (`first`: ahead of the cards already waiting). */
  private queuePop(m: ModalSpec, first = false) {
    if (first) this.ladderQueue.unshift({ pop: m });
    else this.ladderQueue.push({ pop: m });
  }

  private emitClock() {
    this.clockVersion++;
    for (const fn of this.clockListeners) fn();
  }

  // ---------- lifecycle ----------

  setScreen(s: AppScreen) {
    this.screen = s;
    this.syncScene();
    this.emit();
  }

  /**
   * v0.15 where the sound is: the game proper (game music, ambience) once the game screen is up with no welcome card
   * over it; the title, New Game, Scenarios and the welcome card keep the menus' Terminal music.
   */
  private syncScene() {
    const welcome = this.modal?.kind === 'welcome' || this.modalBelow?.kind === 'welcome';
    sound.setScene(this.screen === 'game' && !welcome);
  }

  startNewGame(opts: NewGameOptions) {
    this.game = createGame(opts);
    this.game.autoHold = null; // v0.15 a new game is the player's to start (not an old save waiting on a decision)
    this.afterLoad(true);
    this.saveAuto();
    this.emit();
  }

  /** v0.12 Scenarios: a new game of scenario `id` (Retry plays the same one again: same seed, same start). */
  startScenario(id: string) {
    this.game = createScenario(id);
    this.game.autoHold = null;
    this.afterLoad(true);
    this.saveAuto();
    this.emit();
  }

  /** v0.12 keeps the best result of a finished scenario on this device (more stars, then a higher value). */
  recordScenario(g: GameState) {
    const r = scenarioOutcome(g);
    if (!g.scen || !r) return;
    const old = this.settings.scenarioBest[g.scen.id];
    if (old && (old.stars > r.stars || (old.stars === r.stars && old.value >= r.value))) return;
    this.setSettings({ scenarioBest: { ...this.settings.scenarioBest, [g.scen.id]: { stars: r.stars, value: r.value, at: Date.now() } } });
  }

  loadGame(state: GameState) {
    this.game = state;
    this.afterLoad();
    this.emit();
  }

  /** `welcome`: a new game (v0.15 its welcome card opens, with the low chime; a load never shows it). */
  private afterLoad(welcome = false) {
    // v0.11 the game follows the player's Pace setting (the director redraws the spells still to come).
    if (this.game && !this.game.gameOver) setPace(this.game, this.settings.pace);
    // v0.7.2.2: the normal re-plan (the same settle the first clock tick runs) before the first look, so empty legs
    // left behind by an older version (a moved trip's ferries) are already cleaned up when the Schedule opens.
    if (this.game && !this.game.gameOver) settle(this.game);
    prepareAsyncSave();
    this.savedNow = -1;
    this.savedMark = '';
    this.decisionDeferred = null;
    this.lastMsgId = this.game?.messages[0]?.id ?? null;
    takeCues(); // what loading and the first settle raised is old news
    // v0.27.7 a fresh Ops log for this game (the problems already open show as Needs you).
    this.log = [];
    this.logSeen = 0;
    this.needs = [];
    this.solved = [];
    this.needsAt = -1;
    this.needsDirty = true;
    this.dayMark = null;
    for (const t of this.toasts) this.clearToastTimer(t.id);
    this.toasts = [];
    if (this.game) this.needs = safe(() => needsYou(this.game!), []);
    this.ladderQueue = [];
    this.ladderSeen = new Set();
    this.hintShown = new Set();
    this.welcomed = new Set();
    this.monthSaved = null;
    this.exact = this.game?.now ?? 0;
    this.paused = true;
    // v0.15 a pause the game made before the save carries over (with its speed); otherwise the load is the player's pause.
    this.hold = this.game ? holdFromSave(this.game, this.settings.autoPause.decision) : null;
    if (this.hold?.resume) this.speed = this.hold.resume;
    this.pauseReason = this.hold ? topReason(this.hold.items) : null;
    this.rulesSeen = new Set(this.game ? pausingRuleKeys(this.game) : []);
    this.syncHold();
    this.nav = { tab: 'map' };
    this.modal = welcome && this.game && !this.game.gameOver ? { kind: 'welcome' } : null;
    // v0.30.9 the morning brief on a loaded game (Settings › Morning brief).
    if (!this.modal && !welcome && this.game && !this.game.gameOver && this.settings.brief && !this.game.scen) this.modal = { kind: 'brief' };
    this.modalBelow = null;
    this.screen = 'game';
    this.syncScene();
    if (this.modal?.kind === 'welcome') sound.welcomeChime();
    // v0.9 §5.2 heads earned in an old save: the load posted 'N department heads are available' (now, unread), which the
    // lastMsgId above marks as seen; queue its celebration card here, once per session.
    const g = this.game;
    if (g && !g.gameOver) {
      const m = g.messages.find((x) => x.t === g.now && !x.read && x.topic === 'head' && HEADS_AVAILABLE.test(x.title));
      if (m && !this.headCardsShown.has(m.id)) { this.headCardsShown.add(m.id); this.queueHead(m); this.flushLadder(); }
    }
    this.startLoop();
  }

  /** v0.9 §5.2 backfill messages whose card this session already opened. */
  private headCardsShown = new Set<string>();

  /** Always writes the autosave (even with Autosave off), unless the game is over. */
  quitToTitle() {
    this.saveAuto(true);
    this.stopLoop();
    this.game = null;
    this.modal = null;
    this.screen = 'title';
    this.syncScene();
    this.emit();
  }

  private lastAutosave = 0;
  private saveWarned = false;
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;

  private saveFailed() {
    if (this.saveWarned) return;
    this.saveWarned = true;
    this.toast('bad', 'Autosave failed', 'Browser storage is full or unavailable. Delete old saves in Menu → Save game.');
  }

  /** Synchronous autosave (leaving the page, quitting). `force` ignores the Autosave setting. */
  saveAuto(force = false): boolean {
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = null;
    const g = this.game;
    if (!g || g.gameOver || !(force || this.settings.autosave)) return false;
    const mark = this.mark(g);
    if (mark === this.savedMark) return true;
    supersedeAsyncSave(autosaveSlot(g));
    // Round 4: settled first (statuses, re-plans), so the saved state is the one the next frame would start from and a
    // reload serializes identically.
    if (!g.gameOver) settle(g);
    // v0.30.10 a full storage first frees the v0.30.9 monthly copy (engine/save.ts setRoomy).
    const ok = saveToSlot(g, autosaveSlot(g));
    if (ok) {
      // The game was settled just above: the same state as the autosave.
      this.monthBackup(g, g.now, () => { const meta = metaFor(g, MONTH_SLOT); return { text: serialize(g, MONTH_SLOT, meta), meta }; });
      this.savedNow = g.now;
      this.savedMark = mark;
    } else this.saveFailed();
    this.lastAutosave = performance.now();
    return ok;
  }

  /**
   * v0.30.9 once per game month (never in a scenario), after a good autosave: a copy for Load game › Start of the
   * month. v0.30.10 in IndexedDB (ui/monthBackup.ts), never in localStorage. The text is the autosave's own (taken
   * when it was settled), so the backup never touches the game. Best effort.
   */
  private monthBackup(g: GameState, at: number, saved: () => { text: string; meta: SaveMeta }): void {
    if (g.scen || g.gameOver || this.monthBusy) return;
    if (this.monthSaved === null) {
      // First good autosave of a session: learn the backup's month; the next autosave writes it if needed.
      this.monthBusy = true;
      void monthBackupMeta().then((m) => {
        this.monthSaved = m && m.company === g.company.name ? monthKey(m.now) : -1;
      }).finally(() => { this.monthBusy = false; });
      return;
    }
    const mk = monthKey(at);
    if (this.monthSaved === mk) return;
    const { text, meta } = saved();
    this.monthBusy = true;
    void writeIdbSave(MONTH_SLOT, text, meta).then((ok) => {
      if (ok) this.monthSaved = mk;
    }).finally(() => { this.monthBusy = false; });
  }
  private monthBusy = false;
  private monthSaved: number | null = null;

  /** Autosave off the main thread (pause, month end): serialize here, compress in a worker. */
  saveAutoSoon() {
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = null;
    const g = this.game;
    if (!g || g.gameOver || !this.settings.autosave) return;
    const mark = this.mark(g);
    if (mark === this.savedMark) return;
    const now = g.now;
    this.lastAutosave = performance.now();
    if (!g.gameOver) settle(g);
    const slot = autosaveSlot(g);
    const meta = metaFor(g, slot);
    const text = serialize(g, slot, meta);
    const sent = saveTextAsync(text, slot, meta, (ok, latest) => {
      if (ok && latest) {
        if (this.game === g) this.monthBackup(g, now, () => ({ text, meta }));
        this.savedNow = now;
        this.savedMark = mark;
      } else if (!ok && this.game === g) this.saveAuto();
    });
    if (!sent) this.saveAuto();
  }

  /**
   * v0.25 (perf) Menu → Save game: compressed in the worker (no 0.3-0.6 s freeze on the tap), the state as it is now.
   * Falls back to the synchronous save when no worker runs or it fails; `done` says whether the slot was written.
   */
  saveToSlotSoon(slot: string, done: (ok: boolean) => void): void {
    const g = this.game;
    if (!g) return done(false);
    const meta = metaFor(g, slot);
    const text = serialize(g, slot, meta);
    // v0.30.10 save slots go to IndexedDB (ui/idbSaves.ts): localStorage holds one big airline at most. Without it
    // (or on a failure) the old way below.
    if (hasIdb()) {
      void writeIdbSave(slot, text, meta).then((ok) => (ok ? done(true) : this.saveToStorageSoon(g, slot, meta, text, done)));
      return;
    }
    this.saveToStorageSoon(g, slot, meta, text, done);
  }

  private saveToStorageSoon(g: GameState, slot: string, meta: SaveMeta, text: string, done: (ok: boolean) => void): void {
    const sync = () => {
      supersedeAsyncSave(slot);
      done(saveToSlot(g, slot));
    };
    const sent = saveTextAsync(text, slot, meta, (ok, latest) => {
      if (ok) {
        if (latest) done(true);
      } else if (this.game === g) sync();
      else done(false);
    });
    if (!sent) sync();
  }

  private mark(g: GameState): string {
    return `${g.now}:${this.edits}`;
  }

  /** Throttled autosave run outside the animation frame to avoid hitches. */
  private scheduleAutosave() {
    if (this.autosaveTimer || performance.now() - this.lastAutosave < 30_000) return;
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = null;
      this.saveAutoSoon();
    }, 50);
  }

  // ---------- time ----------

  /** Time is held while a decision waits (when decisions auto-pause) or the game is over. */
  get blocked(): boolean {
    const g = this.game;
    if (!g) return true;
    if (g.gameOver) return true;
    return this.settings.autoPause.decision && g.decisions.length > 0;
  }

  setSpeed(s: GameSpeed) {
    this.speed = s;
    this.paused = false;
    this.pauseReason = null;
    this.dropHold();
    // v0.9.1 (the player): pause and resume make no sound at all.
    this.emit();
  }

  /** v0.19 (perf) a Map gesture starts (true) or has ended, its fling and easing included (false). */
  mapGesture(on: boolean) {
    if (on) {
      // A gesture whose end was never seen (a fling stopped by a tap) holds nothing past its time.
      const now = performance.now();
      if (!this.gestureAt || now - this.gestureAt > GESTURE_HOLD_MS) this.gestureAt = now;
      return;
    }
    this.gestureAt = 0;
    if (this.gestureEmit) this.emit();
  }

  togglePause() {
    this.paused = !this.paused;
    this.pauseReason = null;
    // v0.15 Play goes on now (the player's call); Pause is the player's own and stays after anything is answered.
    this.dropHold();
    this.emit();
    // After the paused state paints; skipped when nothing moved since the last save.
    if (this.paused) setTimeout(() => this.saveAutoSoon(), 0);
  }

  /** 'Look first': shuts the self-opening decision dialog; time stays held (blocked) until it is answered. */
  deferDecision() {
    const g = this.game;
    this.decisionDeferred = g ? g.decisions.map((d) => d.id).join(',') : null;
    this.emit();
  }

  /** Whether the oldest decision opens by itself now. */
  get decisionOpen(): boolean {
    const g = this.game;
    if (!g || !g.decisions.length || !this.settings.autoPause.decision) return false;
    return this.decisionDeferred !== g.decisions.map((d) => d.id).join(',');
  }

  /** Re-opens a decision set aside with 'Look first'. */
  reopenDecision() {
    this.decisionDeferred = null;
    this.emit();
  }

  private startLoop() {
    this.stopLoop();
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(100, now - this.last);
      this.last = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private stopLoop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Advances game time by dt real ms: events up to floor(exact), React refresh at most once per game hour. */
  private frame(dt: number) {
    const g = this.game;
    if (!g || this.paused || this.blocked || this.modal || this.holdTime) return;
    this.exact += dt * minutesPerMs(this.speed);
    const target = Math.floor(this.exact);
    if (target > g.now) {
      const month = monthKey(g.now);
      // v0.14.1 (merge) a step back to fall back on when the engine throws mid-frame (a copy every 6 game hours: ~8 ms,
      // under 0.3 % of a frame budget at 4×), never a game left half-stepped.
      if (!this.frameSnap || this.frameSnap.g !== g || g.now - this.frameSnap.at >= FRAME_SNAP_MIN || g.now < this.frameSnap.at) this.frameSnap = { g, at: g.now, copy: previewCopy(g) };
      // Only reasons the settings honour stop the loop; the others are dropped inside advanceTo.
      let res: ReturnType<typeof advanceTo>;
      try {
        // v0.25 (perf) split: a heavy midnight runs over a few frames (its phases in order, nothing else in between).
        // v0.30.5 (perf) a busy stretch (a big fleet's crew re-plans) runs over several frames: the step ends at the
        // next game minute once this frame's time is used, so the map keeps drawing; the clock catches up after.
        const t0 = performance.now();
        res = advanceTo(g, target, this.honoured(), true, () => performance.now() - t0 > FRAME_ENGINE_MS);
        if (g.now < target) this.exact = Math.min(this.exact, g.now + CATCH_UP_MIN);
      } catch (e) {
        this.frameThrew(g, e);
        return;
      }
      const hour = res.hourChanged;
      // Alarm self-check: withheld crew alarms go quietly into Bug reports.
      if (g.selfCheck?.pending.length) fileSelfChecks(g);
      // v0.22.1 and every alarm that did reach the player, as quietly (for the cross-check).
      if (g.selfCheck?.alarms?.length) fileCrewAlarms(g);
      if (res.pause) this.autoPause(res.pause);
      if (monthKey(g.now) !== month) this.scheduleAutosave();
      const fresh = this.surfaceMessages();
      if (this.paused || fresh) this.emit();
      else if (hour) {
        // v0.19 (perf) mid-gesture on the Map the hourly refresh waits (mapGesture(false) sends it).
        if (this.gestureAt && performance.now() - this.gestureAt < GESTURE_HOLD_MS) this.gestureEmit = true;
        else this.emit();
      }
    }
    const step = CLOCK_STEP[this.speed];
    const label = Math.floor(this.exact / step);
    if (label !== this.clockLabel) {
      this.clockLabel = label;
      this.emitClock();
    }
  }

  /** v0.14.1 (merge) the frame loop's fallback state (crew/atomic previewCopy) and the game minute it was taken. */
  private frameSnap: { g: GameState; at: number; copy: GameState } | null = null;

  /**
   * v0.14.1 (merge) the engine threw inside a frame: the game goes back to the last step back (at most 6 game hours),
   * pauses and says so; the error is logged. Never a half-applied step running on.
   */
  frameThrew(g: GameState, e: unknown): void {
    console.error('[frame] the game step failed; going back to', this.frameSnap?.at, e);
    const snap = this.frameSnap;
    this.frameSnap = null;
    if (snap && snap.g === g) restoreState(g, snap.copy);
    this.exact = g.now;
    this.paused = true;
    this.toast('bad', 'Something went wrong', 'The game stepped back a little and paused. Press play to go on.');
    this.emit();
  }

  /** Pause reasons the settings honour. */
  private honoured(): Set<PauseReason> {
    // v0.7: the market pause only with market alerts on.
    // v0.30.9 practice mode: every reason stops the clock.
    return new Set((Object.keys(this.settings.autoPause) as PauseReason[]).filter((r) => this.settings.practice || (this.settings.autoPause[r] && (r !== 'marketOffer' || this.settings.marketAlerts))));
  }

  /**
   * The game stops the clock by itself. v0.15 it remembers the speed it was running at (none when the clock was already
   * stopped by the player) and what the pause is about (`keys`: computed when omitted); reasons stack.
   */
  private autoPause(reason: PauseReason, keys?: string[]) {
    const g = this.game;
    // v0.16.1 a crew alarm about no flight (the step's own settle re-cut the duty and the flight is legal again) stops
    // nothing: a pause with nothing to resolve stayed on screen as "PAUSED · Crew out of hours" until Play (s0501).
    if (g && CREW_REASONS.has(reason)) {
      keys ??= pauseKeys(g, reason, this.rulesSeen);
      if (!keys.length) return;
    }
    if (!this.paused || !this.hold) this.hold = { resume: this.paused ? null : this.speed, items: [] };
    this.paused = true;
    if (g) {
      this.hold = addItem(this.hold, { reason, keys: keys ?? pauseKeys(g, reason, this.rulesSeen) });
      if (reason === 'rule') for (const k of pausingRuleKeys(g)) this.rulesSeen.add(k);
    }
    this.pauseReason = topReason(this.hold.items) ?? reason;
    this.syncHold();
    if (g) this.exact = g.now;
  }

  /**
   * v0.15 drops the reasons now resolved; the last one gone, the clock runs again at the speed it had (a pause the player
   * made stays). The top bar then names the next reason still waiting, or nothing.
   */
  private reviewHold() {
    const g = this.game;
    const h = this.hold;
    if (!g || !h) return;
    if (!this.paused || g.gameOver) return this.dropHold();
    const items = pendingItems(g, h);
    if (items.length === h.items.length) return;
    if (items.length) {
      this.hold = { resume: h.resume, items };
      this.pauseReason = topReason(items);
    } else {
      this.hold = null;
      this.pauseReason = null;
      if (h.resume !== null) {
        this.speed = h.resume;
        this.paused = false;
        this.exact = g.now;
      }
    }
    this.syncHold();
  }

  private dropHold() {
    if (!this.hold) return;
    this.hold = null;
    this.syncHold();
  }

  /** v0.15 the hold goes into the save with the game (GameState.autoHold; null = nothing held). */
  private syncHold() {
    if (this.game) this.game.autoHold = holdToSave(this.hold);
  }

  /** v0.15 the open phone call the clock waits on (the pause badge opens it again), if any. */
  get heldCall(): string | null {
    const g = this.game;
    const it = this.hold?.items.find((x) => x.reason === 'urgentOffer');
    if (!g || !it) return null;
    const open = new Set(subjectsOf(g, 'urgentOffer'));
    return it.keys.find((k) => open.has(k) && g.offers[k].call) ?? null;
  }

  /** v0.15 dev helpers that post through the engine take its pause requests the way the clock does. */
  private devPause() {
    const p = takePause(this.honoured());
    if (p) this.autoPause(p);
  }

  /** v0.27.7 new messages go to the Ops log (silently: only cues sound). Returns whether anything new arrived. */
  private surfaceMessages(): boolean {
    this.drainCues();
    const fresh = this.takeFresh();
    for (const m of fresh) {
      // v0.9.1 its cue already logged it (and made its sound).
      const cued = this.cueToasted.delete(m.id);
      // v0.7.1: the first warning of each kind of problem gets its one-time hint (never over another dialog).
      this.queueHint(m);
      if (m.topic === 'ladder') this.queueLadder(m.id);
      else this.queueHead(m);
      if (!cued) this.logMessage(m);
    }
    this.flushLadder();
    this.refreshNeeds();
    return fresh.length > 0;
  }

  /** v0.27.9 a cue's kind; a general cue (a lead, a decision) takes its message's kind, so each kind keeps its colour. */
  private catOf(e: CueEvent): LogCat {
    const c = catOfCue(e.cue);
    if (c !== 'other' || !e.msgId || !this.game) return c;
    const ms = this.game.messages;
    for (let i = ms.length - 1; i >= 0 && i >= ms.length - 400; i--) if (ms[i].id === e.msgId) return catOfMessage(ms[i]);
    return c;
  }

  /** v0.27.7 an Inbox message as a log line (hidden market alerts stay out). */
  private logMessage(m: Message) {
    if (!this.shows(m)) return;
    const red = m.topic === 'crewRed' || m.topic === 'crewHours';
    const title = red ? crewRedTitle(m) : m.topic === 'market' ? m.title.replace(/^Market: /, 'Market: ') : m.title;
    const body = m.topic === 'market' ? marketToastBody(m) : m.body.length > 160 ? m.body.slice(0, 157) + '…' : m.body;
    this.logEvent({
      tone: red ? 'bad' : m.tone === 'info' ? (m.topic === 'world' ? 'dim' : 'info') : m.tone, cat: catOfMessage(m), trophy: m.topic === 'achievement' || m.topic === 'ladder',
      title, body, ref: m.ref, msgId: m.id, key: keyOf(undefined, m.ref, m.topic),
    });
  }

  /** Messages since the last look, oldest first. */
  private takeFresh(): Message[] {
    const g = this.game!;
    const fresh: Message[] = [];
    for (const m of g.messages) {
      if (m.id === this.lastMsgId) break;
      fresh.push(m);
    }
    this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
    return fresh.reverse();
  }

  /** v0.9 §5.4 a head just earned (or several, from an old save) queues its celebration card; true when queued. */
  private queueHead(m: Message): boolean {
    if (m.topic !== 'head' || !(HEAD_EARNED.test(m.title) || HEADS_AVAILABLE.test(m.title))) return false;
    const g = this.game;
    if (!g) return false;
    const ids = m.ref?.kind === 'head' && HEAD_EARNED.test(m.title) ? [m.ref.id as HeadId]
      : headsView(g).filter((h) => h.unlocked && !h.person).map((h) => h.id);
    if (!ids.length || this.ladderQueue.some((q) => 'head' in q && q.head[0] === ids[0])) return false;
    this.ladderQueue.push({ head: ids });
    return true;
  }

  private queueLadder(id: string) {
    if (this.ladderSeen.has(id) || this.ladderQueue.some((q) => 'ladder' in q && q.ladder === id)) return;
    this.ladderQueue.push({ ladder: id });
  }

  /** v0.7.1: a warn/bad message about a kind of problem not yet explained queues its first-time hint (once per session). */
  private queueHint(m: Message) {
    const p = m.problem;
    if (!p || (m.tone !== 'warn' && m.tone !== 'bad')) return;
    // Only kinds with a story (HINTS): never an empty dialog.
    if (!HINTS[p.kind]) return;
    if (this.settings.hintsSeen.includes(p.kind) || this.hintShown.has(p.kind)) return;
    if (this.ladderQueue.some((q) => 'hint' in q && q.hint.kind === p.kind)) return;
    this.ladderQueue.push({ hint: p });
  }

  /** 'Don't show again' on a first-time hint. */
  hintSeen(kind: string) {
    if (!this.settings.hintsSeen.includes(kind)) this.setSettings({ hintsSeen: [...this.settings.hintsSeen, kind] });
  }

  /** Opens the next ladder celebration or first-time hint when the modal slot is free (never over another dialog or a decision). */
  private flushLadder(): void {
    if (this.modal || !this.game || this.game.gameOver || this.decisionOpen || !this.ladderQueue.length) return;
    const q = this.ladderQueue.shift()!;
    if ('pop' in q) {
      const m = q.pop;
      // Gone meanwhile (answered on the offer card, the aircraft sold): nothing to show.
      if (m.kind === 'counterReply' && !(m.offerId ? this.game.offers[m.offerId] : this.game.contracts[m.contractId ?? ''])) return this.flushLadder();
      if ((m.kind === 'delivered' || m.kind === 'followDelivery') && !this.game.fleet[m.aircraftId]) return this.flushLadder();
      if (m.kind === 'routeNews' && !this.game.network?.routes[m.routeId]) return this.flushLadder();
      // answered on the offer card, lapsed or taken meanwhile: no call
      if (m.kind === 'offerCall' && !(this.game.offers[m.offerId]?.status === 'open' && this.game.offers[m.offerId].expires > this.game.now)) return this.flushLadder();
      this.modal = m;
      // v0.12 the delivery chime rings with its card (the card is its note; the Inbox keeps the message).
      if (m.kind === 'delivered') this.playDiet(['good']);
      this.toasts = this.toasts.filter((t) => !t.leaving);
      return;
    }
    if ('head' in q) {
      // Hired meanwhile (Company › Team): nothing to celebrate any more.
      const open = q.head.filter((id) => !headView(this.game!, id).person);
      if (!open.length) return this.flushLadder();
      this.modal = { kind: 'headUnlocked', id: open[0], ids: open.length > 1 ? open : undefined };
      return;
    }
    if ('hint' in q) {
      if (this.settings.hintsSeen.includes(q.hint.kind)) { this.hintShown.add(q.hint.kind); return this.flushLadder(); }
      // Fixed by the time the slot freed: keep the hint for the next time that kind appears.
      if (!problemFor(this.game, q.hint)) return this.flushLadder();
      this.hintShown.add(q.hint.kind);
      this.modal = { kind: 'problem', subject: q.hint, hint: true };
      return;
    }
    const id = q.ladder;
    this.ladderSeen.add(id);
    if (!this.game.messages.some((m) => m.id === id)) return this.flushLadder();
    this.modal = { kind: 'ladderStep', messageId: id };
  }

  /** v0.7: whether the Inbox, badges and toasts show this message (market alerts can be turned off). */
  shows(m: Message): boolean {
    // v0.28.3 an answer to our own request to lessors always shows: the switch is for unasked market offers.
    // v0.30.9 a kind the player muted from a message stays quiet (still in the Inbox).
    if (this.settings.muted.length && this.settings.muted.includes(muteKey(m))) return false;
    if (m.snooze && this.game && m.snooze > this.game.now) return false;
    return m.topic !== 'market' || this.settings.marketAlerts || m.ref?.kind === 'rfp';
  }

  /** v0.7: player edits so far (actions and direct updates); useThrottledNow passes these through at once. */
  get editCount(): number {
    return this.edits;
  }

  /** v0.7: the clock is running (time moves by itself). */
  get running(): boolean {
    return !!this.game && !this.paused && !this.blocked && !this.modal && !this.holdTime;
  }

  // ---------- actions ----------

  /** Runs a player action against the game, toasts the result and re-renders. */
  act<T>(fn: (g: GameState) => ActionResult<T>, opts: { toastOk?: boolean } = {}): ActionResult<T> {
    const g = this.game;
    if (!g) return { ok: false, error: 'No game loaded' };
    clearPause();
    this.edits++;
    // An engine throw must not take the UI down; report it as a refused action. v0.14.1 (merge) nor leave the game
    // half-changed: the state goes back to before the action (a copy, ~8 ms on a seven-aircraft save). The cross-module
    // follow-ups (e.g. crew re-sync) run inside the guard too.
    const res: ActionResult<T> = guarded(g, () => asStep(() => {
      const r = fn(g);
      settle(g);
      // v0.15 a crew card already dealt with (Crew Control, the roster board) no longer holds the clock.
      withdrawHandled(g);
      return r;
    }), (e) => {
      console.warn('[act]', e);
      return { ok: false, error: 'Something went wrong with that action: nothing was changed.' };
    });
    // v0.15.1 (perf) the screens' read-side caches start over after every action.
    touchUi();
    // Pauses the action raised (e.g. crewShortage on accept).
    const pause = takePause(this.honoured());
    if (pause && pause !== 'decision') this.autoPause(pause);
    // v0.9.1 the action's cues show (and chime) with their notes; the result toast only when none did.
    const cued = this.drainCues();
    if (!res.ok) {
      this.toast('bad', 'Not possible', res.error);
      sound.event('error');
    } else if (opts.toastOk !== false && res.msg && !cued) this.toast('good', res.msg);
    // The action's own messages are not toasted (its result is); ladder steps and heads still get their card, problems their hint.
    for (const m of this.takeFresh()) {
      const cueShown = this.cueToasted.delete(m.id);
      if (m.topic === 'ladder') this.queueLadder(m.id);
      else this.queueHead(m);
      // v0.27.7 the action's own messages go to the log too (the player likes to know everything).
      if (!cueShown) this.logMessage(m);
      this.queueHint(m);
    }
    this.flushLadder();
    this.needsDirty = true;
    this.emit();
    return res;
  }

  /**
   * v0.9 §R.5 a move onto a published day off asks first ("Take Ana Silva's day off?"): morale −6, the day off moves.
   * The roster board's drop and dev.offBreak use it.
   */
  askTakeOff(dutyId: string, fromCrewId: string, toCrewId: string, scope: MoveScope, t: DropTarget) {
    const who = this.game?.crew[toCrewId];
    // 'Takes Ana's day off Tue 4 Nov; it moves to Thu 13 Nov (morale −6)' → the day in the title, the rest once below.
    const m = /^Takes .+?'s day off (.+?)(?:; it moves to (.+?))? \(morale (.+?)\)$/.exec(t.offBreak ?? '');
    this.openModal({
      kind: 'confirm', title: `Take ${who ? `${who.first} ${who.last}'s` : 'their'} day off${m ? ` on ${m[1]}` : ''}?`, confirm: 'Take the day',
      body: m ? `${m[2] ? `It moves to ${m[2]}. ` : ''}Morale ${m[3]}.` : `${t.offBreak}.`,
      onConfirm: () => this.act((gg) => moveDuty(gg, dutyId, fromCrewId, toCrewId, scope, { takeOff: true })),
    });
  }

  /**
   * v0.17 the aircraft market's card actions (problems/leasing.ts ids 'dealPay', 'dealLc', 'dealSign', 'dealWalk',
   * 'techReps', 'aocApply'): acted on here, then the deal row (or the aircraft) opens. False: not a market action.
   */
  leasingAction(a: ProblemAction): boolean {
    const g = this.game;
    if (!g) return false;
    const id = 'tab' in a.open ? a.open.sel?.id : undefined;
    const toDeal = (dealId: string) => this.navigate('fleet', { view: 'market', sel: { kind: 'deal', id: dealId } });
    switch (a.id) {
      case 'dealPay':
      case 'dealLc':
        if (!id) return false;
        this.closeModal();
        this.act((gg) => meetConditions(gg, id, a.id === 'dealLc' ? 'lc' : 'cash'));
        toDeal(id);
        return true;
      case 'dealSign':
        if (!id) return false;
        this.closeModal();
        this.act((gg) => signLease(gg, id));
        toDeal(id);
        return true;
      case 'dealWalk':
        if (!id) return false;
        this.closeModal();
        this.walkAwayAsk(id);
        return true;
      case 'techReps':
        if (!id) return false;
        this.closeModal();
        this.act((gg) => addTechRepsToInduction(gg, id));
        this.navigate('fleet', { sel: { kind: 'aircraft', id } });
        return true;
      case 'aocApply':
        this.openModal({ kind: 'aoc' });
        return true;
    }
    return false;
  }

  /** v0.17 walk away from a lease deal: asks first when the holding deposit would be lost (after approval). */
  walkAwayAsk(dealId: string) {
    const g = this.game;
    const d = g?.leasing?.deals.find((x) => x.id === dealId);
    if (!g || !d) return;
    const go = () => {
      this.act((gg) => walkAway(gg, dealId));
      this.navigate('fleet', { view: 'market', sel: { kind: 'deal', id: dealId } });
    };
    if (d.stage !== 'approved') return go();
    const who = d.offer.lessor.replace(' (used sale)', '');
    this.openModal({
      kind: 'confirm', title: 'Walk away from the lease?', confirm: 'Walk away',
      body: `${who} keeps the ${money(d.holding)} holding deposit. Signing costs ${money(cashToSign(g, d))} now.`,
      onConfirm: go,
    });
  }

  /** Mutates game state directly (no validation needed) and re-renders. */
  update(fn: (g: GameState) => void) {
    if (!this.game) return;
    this.edits++;
    asStep(() => fn(this.game!));
    touchUi();
    this.emit();
  }

  /** v0.7.3 dev scenes: builds one, settles, opens it (flight sheet / duty modal / Crew Control); returns the id. */
  private devScene(build: (g: GameState) => string, open: 'sheet' | 'duty' | 'crewControl'): string {
    const g = this.game;
    if (!g) return '';
    const id = build(g);
    settle(g);
    this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
    if (id) this.openModal(open === 'sheet' ? { kind: 'sheet', refs: [{ kind: 'flight', id }] } : open === 'duty' ? { kind: 'duty', id } : { kind: 'crewControl', flightId: id });
    this.emit();
    return id;
  }

  /** v0.8 dev offers: builds one, settles, opens the offer dialog on the Contracts market; returns the offer id. */
  private devOffer(build: (g: GameState) => string): string {
    const g = this.game;
    if (!g) return '';
    const id = build(g);
    settle(g);
    this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
    if (id && g.offers[id]) {
      this.nav = { tab: 'contracts', view: 'market' };
      this.openModal({ kind: 'offer', offerId: id });
    }
    this.emit();
    return id;
  }

  // ---------- navigation & UI ----------

  navigate(tab: Tab, extra: Omit<Nav, 'tab'> = {}) {
    // v0.11 Clients moved from Company to Contracts; older links still land there.
    if (tab === 'company' && extra.view === 'clients') tab = 'contracts';
    // v0.23.1 the Network has its own screen (report bmwdolc94ctrb); older links to Contracts › Network land there.
    if (tab === 'contracts' && extra.view === 'network') { tab = 'network'; extra = { ...extra, view: undefined }; }
    this.nav = { tab, ...extra };
    this.emit();
    document.querySelector('.main')?.scrollTo({ top: 0 });
  }

  /**
   * v0.18 a tap on a person, anywhere: their own sheet (monthly roster). Opened over another dialog, Back returns to it.
   * A person who has left the company: the Crew tab.
   */
  openPerson(crewId: string) {
    if (!this.game?.crew[crewId]) return this.navigate('crew', { view: 'people' });
    const cur = this.modal;
    const back = cur && cur.kind !== 'person' && cur.kind !== 'glossary' && cur.kind !== 'confirm' ? cur : cur?.kind === 'person' ? cur.back : undefined;
    this.openModal({ kind: 'person', crewId, ...(back ? { back } : {}) });
  }

  /** Selects an entity on the current screen (map panel etc.). */
  select(sel: Ref | undefined) {
    // v0.27.9 the map's side panel slides away when nothing is selected any more.
    if (!sel && this.nav.sel && typeof document !== 'undefined') ghostOut(document.querySelector('.ops-panel:not(.ghost-out)'), 'panel');
    this.nav = { ...this.nav, sel };
    this.emit();
  }

  openModal(m: ModalSpec) {
    this.modalBelow = modalUnder(m, this.modal);
    this.modal = m;
    // A dialog takes the stage: quiet toasts (already in the Inbox) must not cover its header.
    this.toasts = [];
    this.syncScene();
    this.emit();
  }

  /** Closes the dialog; the glossary goes back to the dialog it was opened over unless `all`. */
  closeModal(opts: { all?: boolean; /** v0.9.1 the waiting cards stay queued (they come once time runs again) */ hold?: boolean } = {}) {
    const below = !opts.all ? this.modalBelow : null;
    // v0.27.9 the dialog leaves smoothly: a card scales down and fades, a phone sheet slides down (motion.ts).
    if (this.modal) ghostOut(topDialog(), 'modal');
    this.modalBelow = null;
    this.modal = below;
    // v0.15 the welcome card put away: the game proper starts (Terminal crossfades into the game music).
    this.syncScene();
    if (!below && !opts.hold) this.flushLadder();
    this.emit();
  }

  toast(kind: Toast['kind'], title: string, body?: string, extra: ToastExtra = {}) {
    this.pushToast(kind, title, body, extra);
    this.emit();
  }

  /**
   * v0.27.7 in a game a toast is a line in the Ops log (the board in the top bar flips to it; no pop-up). Outside a
   * game (the title screen) it is the short notice at the top it always was.
   */
  private pushToast(kind: Toast['kind'], title: string, body?: string, extra: ToastExtra = {}) {
    if (this.game) {
      const tone: LogTone = extra.tone ?? (kind === 'achievement' ? 'good' : kind);
      this.logEvent({ tone, cat: extra.cat ?? 'other', trophy: kind === 'achievement', title, body, ref: extra.ref, msgId: extra.msgId, key: extra.key });
      return;
    }
    const id = ++this.toastId;
    const t: Toast = { id, kind, title, body, ...extra };
    const kept = pushStack(this.toasts, t);
    for (const x of this.toasts) if (!kept.includes(x)) this.clearToastTimer(x.id);
    this.toasts = kept;
    const ms = toastMs(kind, extra.sticky);
    if (ms !== null) this.armToast(id, ms);
  }

  private armToast(id: number, ms: number) {
    this.clearToastTimer(id);
    // v0.24 paused: the toast waits with its time left (syncToastClock arms it on resume).
    if (this.toastsFrozen) return void this.toastTimers.set(id, { due: 0, left: ms });
    this.toastTimers.set(id, { timer: setTimeout(() => this.dismissToast(id), ms), due: Date.now() + ms, left: ms });
  }

  private clearToastTimer(id: number) {
    const x = this.toastTimers.get(id);
    if (x?.timer) clearTimeout(x.timer);
    this.toastTimers.delete(id);
  }

  /** v0.12.1 a toast hovered or touched stays while held; let go, it keeps what it had left (3 s at least). */
  holdToast(id: number, on: boolean) {
    const t = this.toasts.find((x) => x.id === id && !x.leaving);
    if (!t || !!t.held === on) return;
    const x = this.toastTimers.get(id);
    if (on) {
      if (x?.timer) {
        clearTimeout(x.timer);
        this.toastTimers.set(id, { due: 0, left: Math.max(0, x.due - Date.now()) });
      }
    } else if (x && !t.sticky) this.armToast(id, resumeMs(x.left));
    this.toasts = this.toasts.map((y) => (y.id === id ? { ...y, held: on } : y));
    this.emit();
  }

  dismissToast(id: number) {
    this.clearToastTimer(id);
    if (!this.toasts.some((t) => t.id === id && !t.leaving)) return;
    this.toasts = this.toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
    this.emit();
    setTimeout(() => {
      this.toasts = this.toasts.filter((t) => t.id !== id);
      this.emit();
    }, 260);
  }

  /** The device switched light/dark while Appearance is 'System'. */
  private onSystemTheme() {
    this.theme = activeTheme();
    this.emit();
  }

  setSettings(p: Partial<Settings>) {
    this.settings = { ...this.settings, ...p };
    configureSound(this.settings);
    applyTopGap(this.settings);
    if (p.theme) this.theme = applyTheme(this.settings.theme, () => this.onSystemTheme());
    if (p.device || p.uiSize) setDevicePrefs({ device: this.settings.device, uiSize: this.settings.uiSize });
    if (p.pace && this.game && !this.game.gameOver) setPace(this.game, p.pace);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore
    }
    this.emit();
  }

  /** Console helpers for building screens before every module exists. */
  dev = {
    /** Alarm self-check counters: crew alarms confirmed and withheld, and the last withheld ones. */
    selfCheck: () => {
      const s = this.game?.selfCheck;
      return { confirmed: s?.confirmed ?? 0, withheld: s?.withheld ?? 0, log: s?.log ?? [] };
    },
    demoFlights: (days = 3) => {
      if (!this.game) return 0;
      const n = demoFlights(this.game, undefined, days);
      this.emit();
      return n;
    },
    /** One offer of an archetype (null until B1 lands); opens the offer modal. */
    offer: (archetype?: Archetype) => {
      if (!this.game) return null;
      // v0.12.1 a world tour whatever the company holds (the daily roll waits for a widebody, ETOPS 180 and standing).
      if (archetype === 'worldTour') return this.devOffer((g) => devWorldTour(g)) || null;
      const o = generateOffer(this.game, archetype);
      this.devPause();
      if (o) this.openModal({ kind: 'offer', offerId: o.id });
      this.emit();
      return o?.id ?? null;
    },
    /** v0.10.2 an urgent, high-paying AOG cover that phones in (the call card and its ring); returns the offer id. */
    call: () => {
      const g = this.game;
      if (!g) return null;
      const o = generateOffer(g, 'aogCover', { start: g.now + 26 * 60, wide: false, window: false, paint: false, cabin: false });
      if (!o) return null;
      o.urgency = 'urgent';
      o.call = true;
      // v0.14 a caller waits 30–90 min for the answer.
      o.expires = Math.min(o.expires, g.now + callReplyMin(o.id, o.start - g.now));
      schedule(g, o.expires, 'offer.expire', o.id);
      cue('offerCall', { title: `Phone call: ${o.title}`, ref: { kind: 'offer', id: o.id } });
      this.emit();
      return o.id;
    },
    /** v0.7.4: an aircraft of a type at home base with its crew (e.g. 'b763'); returns its id. */
    addType: (typeId: string, cabinIx = 0) => {
      const g = this.game;
      if (!g) return '';
      const id = devAddType(g, typeId, cabinIx);
      settle(g);
      this.emit();
      return id;
    },
    /** v0.7.4: a long season base whose client wants its cabin (forced request); opens the offer modal. */
    cabinOffer: (layout: 'two-class' | 'all-economy' = 'two-class', required = false, share = 1) => {
      const g = this.game;
      if (!g) return null;
      let o = null;
      // A season base whose cabin rules allow the layout asked for (some want 174+ seats: all economy only).
      for (let i = 0; i < 8 && !(o && o.cabin?.layout === layout); i++) o = generateOffer(g, 'seasonBase', { cabin: { layout, required, share, revert: true }, paint: false, wide: false, start: g.now + 40 * DAY, days: 120 });
      if (o) this.openModal({ kind: 'offer', offerId: o.id });
      this.emit();
      return o?.id ?? null;
    },
    /** v0.5.1: a season base whose client asks for their livery (forced request); opens the offer modal. */
    paintOffer: (kind: PaintKind = 'full', required?: boolean) => {
      const g = this.game;
      if (!g) return null;
      const o = generateOffer(g, 'seasonBase', { paint: { kind, required }, wide: false, start: g.now + 40 * DAY, days: 90 });
      if (o) this.openModal({ kind: 'offer', offerId: o.id });
      this.emit();
      return o?.id ?? null;
    },
    /** v0.5.1: signs a forced paint offer on the first aircraft that can take it (paint on); returns the contract id. */
    paintJob: (kind: PaintKind = 'decals', days = 60) => {
      const g = this.game;
      if (!g) return null;
      for (const lead of [12, 20, 30, 45, 60, 90, 120]) {
        const o = generateOffer(g, 'seasonBase', { paint: { kind, required: true }, wide: false, start: g.now + lead * DAY, days });
        if (!o) continue;
        const ok = feasibilityAll(g, o.id, { paint: true }).find((r) => r.level !== 'no');
        const res = ok ? acceptOffer(g, o.id, [ok.aircraftId], { paint: true }) : null;
        if (res?.ok) {
          this.emit();
          return res.data!.contractId;
        }
        declineOffer(g, o.id);
      }
      this.emit();
      return null;
    },
    /** Grows the fleet to n aircraft (clones) for perf checks with demoFlights. */
    fleet: (n = 10) => {
      if (!this.game) return 0;
      const added = devFleet(this.game, n);
      this.emit();
      return added;
    },
    /** B5: a sample decision (no engine effect) to check DecisionModal, the Inbox pin and the pause badge. */
    /** v0.11 a disruption card now: on an airborne revenue leg (diversion, medical, technical) or the next one at the gate. */
    disruption: (kind: 'diversion' | 'technical' | 'medical' | 'birdStrike' | 'curfew' | 'ctot' | 'turnaround' | 'sickAway' | 'unruly') => {
      const g = this.game;
      if (!g) return false;
      const air = ['diversion', 'technical', 'medical', 'unruly'].includes(kind);
      const landed = kind === 'birdStrike';
      const list = Object.values(g.flights).filter((f) => {
        if (!f.aircraftId || f.kind !== 'revenue') return false;
        if (air) return f.status === 'enroute' && (f.eta ?? f.sta) > g.now + 40;
        if (landed) return f.status === 'done' && g.fleet[f.aircraftId].at === f.to && !g.fleet[f.aircraftId].flightId;
        const d = f.dutyId ? g.duties[f.dutyId] : undefined;
        return f.status === 'scheduled' && f.std > g.now && !!d && (kind !== 'sickAway' || (d.report > g.now + 30 && d.flightIds[0] === f.id && f.from !== g.company.homeBase && !!g.pairings[d.pairingId]?.slots.some((x) => x.crewId && g.crew[x.crewId]?.loc === f.from)));
      }).sort((a, b) => (kind === 'curfew' ? Number(!!CURFEWS[b.to]) - Number(!!CURFEWS[a.to]) : 0)
        || (kind === 'sickAway' ? Number(b.from !== g.company.homeBase) - Number(a.from !== g.company.homeBase) : 0)
        || (landed ? (b.ata ?? 0) - (a.ata ?? 0) : a.std - b.std));
      let ok = false;
      for (const pick of list.slice(0, 8)) {
        // A weather closure shows on the approach: the clock moves to 25 min before the leg lands.
        if (kind === 'diversion' && (pick.eta ?? pick.sta) - g.now > 40) advanceTo(g, (pick.eta ?? pick.sta) - 25, new Set(['decision']));
        if (air && pick.status !== 'enroute') continue;
        if ((ok = devDisruption(g, kind, pick.id))) break;
      }
      this.devPause();
      this.exact = g.now;
      this.clockLabel = -1;
      this.emitClock();
      this.emit();
      return ok;
    },
    /** v0.11 advances the clock `min` minutes (stops at a new decision); dev and screenshots. */
    advance: (min: number) => {
      const g = this.game;
      if (!g) return;
      const n = g.decisions.length;
      const end = g.now + min;
      for (let i = 0; i < 200 && g.now < end && g.decisions.length <= n; i++) advanceTo(g, Math.min(end, g.now + 10), new Set(['decision']));
      this.exact = g.now;
      this.clockLabel = -1;
      this.emitClock();
      this.emit();
    },
    /** v0.12.1 a storm shuts the next stop of the world tour under way: its card (opens the decision); the id. */
    tourStop: () => {
      const g = this.game;
      if (!g) return '';
      const id = devTourStopClosed(g);
      settle(g);
      if (id) this.openModal({ kind: 'decision', decisionId: id });
      this.emit();
      return id;
    },
    /** v0.12.1 plays `days` on, through every pause (decisions take their defaults when they expire); dev and screenshots. */
    skip: (days: number) => {
      const g = this.game;
      if (!g) return;
      const end = g.now + Math.round(days * 1440);
      for (let i = 0; i < 100_000 && g.now < end && !g.gameOver; i++) advanceTo(g, end, new Set());
      settle(g);
      this.exact = g.now;
      this.clockLabel = -1;
      this.emitClock();
      this.emit();
    },
    /** v0.11 a ramp inspection now on the first aircraft (`cat`: the worst finding wanted, 0 = clean). */
    ramp: (cat = 3) => {
      const g = this.game;
      if (!g) return null;
      const ac = Object.values(g.fleet).find((a) => !a.flightId && a.status === 'available') ?? Object.values(g.fleet)[0];
      ac.maint.deferred = Math.max(ac.maint.deferred, cat >= 3 ? 0.5 : 0.1);
      for (let i = 0; i < 2000; i++) {
        const k = `dev:${i}`;
        const r = rampFindings(g, ac, k);
        const worst = r.cats[2] ? 3 : r.cats[1] ? 2 : r.cats[0] ? 1 : 0;
        if (worst === cat && (cat < 3 || r.action === '3b')) {
          const out = inspect(g, ac, ac.at, undefined, k);
          this.emit();
          return out.id;
        }
      }
      return null;
    },
    /** v0.11 the yearly audit: 'announce' (4 weeks' notice) or held now with a record that brings findings. */
    audit: (mode: 'announce' | 'now' = 'now') => {
      const g = this.game;
      if (!g) return;
      if (mode === 'now') {
        g.stats.incidents = [...(g.stats.incidents ?? []), [g.now - 20 * DAY, 'illegalCrew']];
        const ac = Object.values(g.fleet)[0];
        for (let i = 0; i < 2; i++) {
          const k = Array.from({ length: 400 }, (_, j) => `audit-dev:${i}:${j}`).find((x) => rampFindings(g, ac, x).cats[2] > 0 && rampFindings(g, ac, x).action === '3b');
          if (k) inspect(g, ac, ac.at, undefined, k);
        }
      }
      devAudit(g, mode === 'announce');
      this.emit();
    },
    decision: () => {
      if (!this.game) return null;
      const d = pushDecision(this.game, {
        kind: 'dev', title: 'Sample decision', body: 'A dev-only decision with three options. Choosing one does nothing.', defaultOption: 'b', expires: this.game.now + 6 * 60,
        options: [
          { id: 'a', label: 'Spend money', desc: 'Costs cash, keeps the client happy.', tone: 'good', chips: ['−$12K', 'Reliable +1'] },
          { id: 'b', label: 'Wait and see', desc: 'Nothing happens.' },
          { id: 'c', label: 'Refuse', desc: 'Saves money, upsets the client.', tone: 'bad', chips: ['Clean −1'] },
        ],
      });
      this.devPause();
      this.emit();
      return d.id;
    },
    /** Peak-staffing round: stages a busy month ahead `short` people per role short (screenshots); returns the gaps. */
    peak: (short?: Partial<Record<Role, number>>) => {
      const g = this.game;
      if (!g) return [];
      const gaps = devPeak(g, short);
      this.emit();
      return gaps.map((x) => `${x.monthName} ${x.family} ${x.role} short ${x.short}${x.serious ? ' serious' : ''}${x.late ? ' late' : ''}`);
    },
    /** Fast-forwards `days` game days with a simple policy (accept best offers, decision defaults, hire to staffing). */
    autoplay: (days = 30) => {
      const g = this.game;
      if (!g) return 0;
      const n = autoplay(g, days);
      this.exact = g.now;
      this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
      this.emit();
      this.emitClock();
      return n;
    },
    /** v0.6: everyone's morale set to n (0–100). */
    morale: (n = 30) => {
      const g = this.game;
      if (!g) return 0;
      const crew = Object.values(g.crew);
      for (const c of crew) c.morale = Math.max(0, Math.min(100, n));
      this.emit();
      return crew.length;
    },
    /** v0.6: a crew member (default: the first not on notice) resigns now, with notice. */
    resign: (crewId?: string) => {
      const g = this.game;
      if (!g) return null;
      const id = crewId ?? Object.values(g.crew).find((c) => !c.notice && c.status !== 'joining')?.id;
      const ok = !!id && resignNow(g, id);
      settle(g);
      this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
      this.emit();
      return ok ? id : null;
    },
    /** v0.7: posts an aircraft market offer now and opens Fleet → Market; returns the offer id. */
    marketOffer: (typeId?: string, opts?: { kind?: 'dryLeaseIn' | 'buy'; newBuild?: boolean; site?: string }) => {
      const g = this.game;
      if (!g) return null;
      const id = devMarketOffer(g, typeId, opts);
      settle(g);
      const pause = takePause(this.honoured());
      if (pause) this.autoPause(pause);
      this.surfaceMessages();
      this.navigate('fleet', { view: 'market', sel: { kind: 'market', id } });
      return id;
    },
    /**
     * v0.9.1 a counter-offer and its reply: counters the first open offer an aircraft can fly at +5 % and plays on to
     * the client's answer (its pop-up opens). Returns the offer id, or null.
     */
    counterReply: (): string | null => {
      const g = this.game;
      if (!g) return null;
      for (let i = 0; i < 12 && !Object.values(g.offers).some((o) => o.status === 'open' && !o.counter && o.product.kind !== 'dry' && feasibilityAll(g, o.id).some((x) => x.level !== 'no')); i++) generateOffer(g, 'adhoc');
      for (const o of Object.values(g.offers)) {
        if (o.status !== 'open' || o.counter || o.product.kind === 'dry') continue;
        const r = feasibilityAll(g, o.id).find((x) => x.level !== 'no');
        if (!r) continue;
        const price = o.product.kind === 'wet' ? o.product.ratePerBH * 1.05 : o.product.kind === 'charter' ? o.product.price * 1.05 : 0;
        if (!counterOffer(g, o.id, price, [r.aircraftId]).ok) continue;
        advanceTo(g, (g.offers[o.id].counter?.replyAt ?? g.now) + 1, new Set());
        this.exact = g.now;
        this.surfaceMessages();
        this.emit();
        return o.id;
      }
      return null;
    },
    /** v0.9.1 an aircraft handed over abroad: signs an A320 at `site` and plays on to the handover (its card opens). */
    delivery: (site = 'SCL'): string | null => {
      const g = this.game;
      if (!g) return null;
      const offer = devMarketOffer(g, 'a320ceo', { kind: 'dryLeaseIn', site });
      const r = offer ? acquireAircraft(g, offer) : null;
      if (!r?.ok) return null;
      const ac = g.fleet[r.data!.aircraftId];
      advanceTo(g, (ac.delivery?.handover ?? g.now) + 1, new Set());
      this.exact = g.now;
      this.surfaceMessages();
      this.emit();
      return ac.id;
    },
    /** v0.7: grants an approval now (the ladder goal and its celebration card follow). */
    grant: (id: ApprovalId) => {
      const g = this.game;
      if (!g) return;
      devGrantApproval(g, id);
      settle(g);
      this.surfaceMessages();
      this.emit();
    },
    /** v0.7.1: empties the pilot seats of the next crewed flight within `hours`, runs the ladder and opens Crew Control. */
    crewShortage: (hours = 10, roles?: Role[]) => {
      const g = this.game;
      if (!g) return '';
      const id = devCrewShortage(g, { hours, roles });
      settle(g);
      const pause = takePause(this.honoured());
      if (pause) this.autoPause(pause);
      this.surfaceMessages();
      if (id) this.openModal({ kind: 'crewControl', flightId: id });
      this.emit();
      return id;
    },
    /** v0.7.2: an A330-300 with crew rest seats and an augmented duty booked; opens its flight sheet; returns the flight id. */
    restSeats: () => {
      const g = this.game;
      if (!g) return '';
      const id = devRestSeats(g);
      settle(g);
      this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
      if (id) this.openModal({ kind: 'sheet', refs: [{ kind: 'flight', id }] });
      this.emit();
      return id;
    },
    /** v0.7.3 §7: dev scenes; each opens the flight sheet (flight id) or the duty modal (duty id) and returns the id. */
    restPlan: () => this.devScene(devRestPlan, 'sheet'),
    shortCruise: () => this.devScene(devShortCruise, 'sheet'),
    extension: () => this.devScene(devExtension, 'duty'),
    split: () => this.devScene(devSplit, 'duty'),
    standby: () => this.devScene(devStandby, 'crewControl'),
    /** v0.7.2: an owned aircraft with no work after 10 days (sellable); opens the sale dialog; returns its id. */
    saleReady: () => {
      const g = this.game;
      if (!g) return '';
      const id = devSaleReady(g);
      settle(g);
      this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
      if (id) this.openModal({ kind: 'sell', aircraftId: id });
      this.emit();
      return id;
    },
    /** v0.8 dev scenes: each builds an offer (opens the offer dialog), a mixed-crew duty (duty modal), a client level
     *  (Contracts › Clients) or a world event (its dialog); returns the id ('' when none fits). */
    hajj: () => this.devOffer(devHajj),
    dryLease: () => this.devOffer(devDryLease),
    deportation: () => this.devOffer(devDeportation),
    /** v0.12.1 a world tour offer (TMR unless another client is named: 'Abercrombie & Kent', 'Kuoni Group Travel'). */
    worldTour: (client?: string) => this.devOffer((g) => devWorldTour(g, client)),
    /** v0.16 a far-route offer (any template, or one by id: 'frNoumea', 'ukFalklands', 'klmTriangle', 'tahitiNui'…). */
    farRoute: (id?: string) => this.devOffer((g) => devFarRoute(g, id)),
    evacuation: () => this.devOffer(devEvacuation),
    rivalBid: () => this.devOffer(devRivalBid),
    mixedCrew: () => this.devScene(devMixedCrew, 'duty'),
    level: (clientId?: string, level?: ClientLevel) => {
      const g = this.game;
      if (!g) return '';
      const id = devLevel(g, clientId, level);
      settle(g);
      this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
      if (id) this.navigate('contracts', { view: 'clients', sel: { kind: 'client', id } });
      else this.emit();
      return id;
    },
    /** v0.19 a scheduled route straight to operating (study, Go and every stage done; on sale), on an aircraft by reg. */
    route: (market?: string, reg?: string) => {
      const g = this.game;
      if (!g) return '';
      // Without a market: the first researched one from our own bases (Lisbon–Bissau in a Lisbon game).
      const marketId = market ?? catalogueFor(g).find((m) => !m.closed)?.id ?? 'LIS-OXB';
      const ac = reg ? Object.values(g.fleet).find((a) => a.reg === reg) : Object.values(g.fleet).filter((a) => a.status !== 'leasedOut').sort((a, b) => b.cabin.total - a.cabin.total)[0];
      const id = devLaunchRoute(g, marketId, ac?.id);
      settle(g);
      this.surfaceMessages();
      this.emit();
      return id;
    },
    world: (kind?: WorldEventKind, tpl?: string) => {
      const g = this.game;
      if (!g) return '';
      const id = devWorldEvent(g, kind, tpl);
      settle(g);
      this.surfaceMessages();
      if (id) this.openModal({ kind: 'worldEvent', eventId: id });
      this.emit();
      return id;
    },
    /** v0.14 Commercial: an RFP now (its bid form), you booked on the next fair (Team › Sales trips), a client crisis
     *  ('strike' | 'grounding' | 'bankruptcy'; its event dialog). Each returns the id ('' when none fits). */
    tender: (clientId?: string) => {
      const g = this.game;
      if (!g) return '';
      const id = devTender(g, clientId);
      settle(g);
      this.surfaceMessages();
      if (id) this.openModal({ kind: 'tender', tenderId: id });
      this.emit();
      return id;
    },
    /** v0.19.4 a widebody RFP now ('hajj' | 'umrah' | 'summerLong' | 'winterLong'), its bid form. */
    wideTender: (kind?: WideTenderKind) => {
      const g = this.game;
      if (!g) return '';
      const id = devWideTender(g, kind);
      settle(g);
      this.surfaceMessages();
      if (id) this.openModal({ kind: 'tender', tenderId: id });
      this.emit();
      return id;
    },
    tenderBoard: () => {
      const g = this.game;
      if (!g) return [] as string[];
      const ids = devTenderBoard(g);
      settle(g);
      this.surfaceMessages();
      this.navigate('contracts', { view: 'tenders' });
      return ids;
    },
    /** v0.16.3 a lead in the pipeline now (Contracts › Market › Leads opens on it). */
    lead: (client?: string) => {
      const g = this.game;
      if (!g) return '';
      const id = devLead(g, client);
      settle(g);
      this.surfaceMessages();
      if (id) this.navigate('contracts', { view: 'leads', sel: { kind: 'lead', id } });
      else this.emit();
      return id;
    },
    fair: (fairId?: string) => {
      const g = this.game;
      if (!g) return '';
      const id = devFair(g, fairId);
      settle(g);
      this.surfaceMessages();
      if (id) this.navigate('contracts', { view: 'markets' });
      else this.emit();
      return id;
    },
    crisis: (kind: CrisisKind = 'strike', client?: string) => {
      const g = this.game;
      if (!g) return '';
      const id = devCrisisNow(g, kind, client);
      settle(g);
      this.surfaceMessages();
      if (id) this.openModal({ kind: 'worldEvent', eventId: id });
      this.emit();
      return id;
    },
    /** v0.9 dev scenes: a head unlocked (its card), an achievement (toast), crew out of hours (Crew Control), a slip or
     *  jumbo offer (offer dialog), the rest plan failing at departure (Crew Control), the roster on a DUB tour (board). */
    head: (id: HeadId = 'opsControl') => {
      const g = this.game;
      if (!g) return '';
      const r = devUnlockHead(g, id);
      settle(g);
      this.surfaceMessages();
      this.emit();
      return r;
    },
    achievement: (id = 'cleanSheet') => {
      const g = this.game;
      if (!g) return '';
      const r = devAchievement(g, id);
      settle(g);
      this.surfaceMessages();
      this.emit();
      return r;
    },
    crewHours: (limit?: OohLimit) => {
      const g = this.game;
      if (!g) return '';
      const id = devCrewHours(g, limit);
      settle(g);
      const pause = takePause(this.honoured());
      if (pause) this.autoPause(pause);
      this.surfaceMessages();
      if (id) this.openModal({ kind: 'crewControl', flightId: id });
      this.emit();
      return id;
    },
    slip: (route?: 'MAD-SIN' | 'DIL-LIS') => this.devOffer((g) => devSlipOffer(g, route)),
    /** v0.9 round 4 §5.3: the fleet planner's "position the day before" proposal (inbox message and Team card); the proposal id. */
    position: () => {
      const g = this.game;
      if (!g) return '';
      const id = devPosition(g);
      settle(g);
      this.surfaceMessages();
      this.navigate('inbox');
      this.emit();
      return id;
    },
    jumbo: () => this.devOffer(devJumbo),
    restAtDeparture: () => this.devScene(devRestAtDeparture, 'crewControl'),
    roster: () => {
      const g = this.game;
      if (!g) return '';
      const id = devRoster(g);
      settle(g);
      this.lastMsgId = g.messages[0]?.id ?? this.lastMsgId;
      this.exact = g.now;
      this.navigate('crew', { view: 'board', sel: id ? { kind: 'crew', id } : undefined });
      return id;
    },
    /** v0.9 §R.5: finds a duty whose move would take someone's published day off and opens the board's confirm; returns the duty id. */
    offBreak: () => {
      const g = this.game;
      if (!g) return '';
      const pub = publishedTo(g);
      let tried = 0;
      for (const d of Object.values(g.duties)) {
        if (d.done || d.report < g.now + 12 * 60 || d.report > pub) continue;
        const from = g.pairings[d.pairingId]?.slots.find((x) => x.crewId)?.crewId;
        if (!from || ++tried > 40) continue;
        const t = Object.values(dropTargets(g, d.id, from, 'duty')).find((x) => x.offBreak && x.level !== 'illegal' && x.level !== 'ineligible');
        if (!t) continue;
        this.navigate('crew', { view: 'board' });
        this.askTakeOff(d.id, from, t.crewId, 'duty', t);
        return d.id;
      }
      return '';
    },
    /** v0.9: plays a sound now (Test sounds), or a sound event through the merge (`event`); the played log. */
    sound: (id: Parameters<typeof sound.test>[0] = 'hi') => sound.test(id),
    soundEvent: (e: SoundEvent) => sound.event(e),
    soundLog: () => sound.log.slice(),
    /** B5: React renders per screen (dev builds only), to check the calm-UI budget (≤ ~2/s at 4×). */
    renders: {} as Record<string, number>,
  };
}

/** 'CREW SHORTAGE · AWQ816' from a red-stage message title ('CREW SHORTAGE: AWQ816 in 11 h'; v0.9 also CREW OUT OF HOURS). */
function crewRedTitle(m: Message): string {
  const x = /^(CREW SHORTAGE|CREW OUT OF HOURS): (\S+)/.exec(m.title);
  return x ? `${x[1]} · ${x[2]}` : m.title;
}

/** v0.9 head messages: one head earned ("You've earned an Ops Control duty manager"), several from an old save. */
const HEAD_EARNED = /^You['’]ve earned /;
const HEADS_AVAILABLE = /department heads? (?:is|are) available/i;

function configureSound(s: Settings) {
  sound.configure({ on: s.sound, volume: s.volume, cats: { alerts: true, chimes: true, flights: true, ui: s.soundCats.ui }, ambience: s.ambience, music: s.music, musicVolume: s.musicVolume });
}

/** v0.9 §S.3 soft UI clicks: any button taps; toggles, segmented controls and speed buttons tick (capture, no React). */
function installClickSounds() {
  document.addEventListener('click', (e) => {
    const el = (e.target as Element | null)?.closest?.('button, [role="button"], [role="tab"], a[href]');
    if (!el || (el as HTMLButtonElement).disabled) return;
    let ev: SoundEvent = 'tap';
    if (el.classList.contains('toggle')) ev = el.classList.contains('on') ? 'toggleOff' : 'toggle';
    else if (el.closest('.seg, .speed')) ev = el.classList.contains('sp-pause') ? 'tap' : 'toggle';
    sound.event(ev);
  }, true);
}

/** 'AerCap, Santiago': the lessor and handover city from a market message body (short, quiet toast). */
function marketToastBody(m: Message): string {
  const who = /^(.+?) offers/.exec(m.body)?.[1];
  const at = /handed over at ([^.,]+)/.exec(m.body)?.[1];
  return [who, at].filter(Boolean).join(', ') || (m.body.length > 100 ? m.body.slice(0, 97) + '…' : m.body);
}

export const store = new GameStore();

let resumeSave: string | null = null;
/** A game handed over by a live update; the loading screen resumes it. */
export function setResumeSave(text: string) {
  resumeSave = text;
}
export function takeResumeSave(): string | null {
  const s = resumeSave;
  resumeSave = null;
  return s;
}
configureSound(store.settings);
sound.installUnlock();
if (typeof document !== 'undefined') installClickSounds();
// Handy for debugging and automated testing from the console.
(globalThis as unknown as { __contrail?: GameStore }).__contrail = store;

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') store.saveAuto();
  });
  window.addEventListener('pagehide', () => store.saveAuto());
  window.addEventListener('beforeunload', () => store.saveAuto());
}

export function useStore() {
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store;
}

/** Game state hook — only valid inside the game screen. Re-renders at most once per game hour while running. */
export function useGame(): GameState {
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store.game!;
}

/** Clock hook: re-renders when the displayed clock label changes (CLOCK_STEP); returns fractional game minutes. */
export function useClock(): number {
  useSyncExternalStore(store.subscribeClock, store.getClockVersion);
  return store.exact;
}

/** Continuous game time for imperative animation loops (map planes); read every frame, never via React. */
export function liveMinute(): number {
  return store.exact;
}

applyTopGap(store.settings);
// v0.12 the device is known once main.tsx installs it (and may change with the Device setting).
onDeviceChange(() => applyTopGap(store.settings));

/**
 * v0.7 C2: the game minute for heavy views (roster board). While the clock runs it re-renders at most once per `ms`
 * real milliseconds (trailing) as a transition, so React renders it in time slices between frames; when time stands
 * still, and after any player edit, at once.
 */
export function useThrottledNow(ms = 1000): number {
  const [, setV] = useState(0);
  useEffect(() => {
    let last = performance.now();
    let edits = store.editCount;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const bump = (urgent: boolean) => {
      if (timer) clearTimeout(timer);
      timer = null;
      last = performance.now();
      edits = store.editCount;
      if (urgent) setV((v) => v + 1);
      else startTransition(() => setV((v) => v + 1));
    };
    const on = () => {
      const t = performance.now();
      if (!store.running || store.editCount !== edits) bump(true);
      else if (t - last >= ms) bump(false);
      else timer ??= setTimeout(() => bump(false), ms - (t - last));
    };
    const off = store.subscribe(on);
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [ms]);
  return store.game?.now ?? 0;
}

/** v0.11 the colour theme on screen; re-renders only when it changes (Appearance, or the device under 'System'). */
export function useTheme(): Theme {
  return useSyncExternalStore(store.subscribe, () => store.theme);
}

// Offer flavour text (B1): causes, crises and phrasing so offers read like the job they are.

import { AIRPORT_BY_CODE, type Airport } from '../../data/airports';
import { distance } from '../core/geo';
import { next, type RngHolder } from '../core/rng';
import { DAY, toDate, toLocal } from '../core/time';
import { hajjDates } from '../../data/worldCalendar';

export const AOG_CAUSES = [
  'an engine borescope finding', 'a bird strike on the climb-out', 'a cracked windshield', 'a hard-landing inspection',
  'hail damage after a storm', 'an engine change that overran', 'a flap actuator failure', 'a tail-strike inspection',
  'a cargo door damaged by a loader', 'a fuel leak from the wing tank', 'a lightning strike', 'a landing-gear retraction fault',
  'a catering truck that hit the forward door', 'a tyre burst on the landing roll', 'a flock of gulls ingested on the take-off roll',
  'a pressurisation fault over the sea', 'a bleed-air leak found at the night stop', 'a jet bridge that dented the fuselage',
];

/** Generic crisis openers for an airport without its own list; the blurb prefixes the city ("Juba: …"). */
export const CRISES = [
  'commercial flights are suspended', 'the government has advised its citizens to leave', 'scheduled seats are sold out for weeks',
  'the land borders are closed', 'fighting has closed the airport to scheduled airlines', 'the last scheduled carrier has suspended flights',
];

/** Crisis openers per crisis airport: events that fit the place (volcanoes at Goma, quakes at Adana, coups where they happen). */
export const CRISES_AT: Record<string, string[]> = {
  KBL: [
    'the authorities have ordered foreign embassies to cut their staff within 72 hours',
    'fighting on the airport road has driven off the last foreign carriers',
    'an earthquake in the east has stranded aid workers and dual nationals',
    'Kam Air has grounded its fleet after a rocket landed near the apron',
  ],
  BKO: [
    'a coup overnight has closed the borders and the airport to scheduled airlines',
    'a fuel blockade by armed groups has emptied the pumps and grounded scheduled flights',
    'the junta has ordered several European embassies to close within a week',
    'the Niger has burst its banks and cut the roads out of the capital',
  ],
  JUB: [
    'fighting has reached the outskirts of the capital',
    'the White Nile floods have cut every road out of the city',
    'the last regional carrier has pulled out after shots were fired near the terminal',
    'a cholera outbreak has closed regular services',
  ],
  MGQ: [
    'a truck bomb at the airport checkpoint has halted commercial flights',
    'clan fighting has closed the road between the airport and the city',
    'the government has suspended all foreign carriers pending a security review',
  ],
  BGF: [
    'armed groups have reached the edge of the capital',
    'a disputed election count has turned violent overnight',
    'the Ubangi has flooded the riverside districts and the airport road',
    'the only scheduled carrier has stopped flying after its aircraft was hit by gunfire on the ground',
  ],
  GOM: [
    'rebel fighting has closed the airport to scheduled airlines',
    'Nyiragongo is erupting and lava is moving towards the city',
    'an ash cloud from Nyiragongo has just cleared after a week of closures',
    'an Ebola outbreak in North Kivu has closed regular services',
  ],
  LAD: [
    'fuel-price riots have spread across the capital and foreign carriers have suspended their flights',
    'a general strike has shut the port and the land borders',
    'flash floods have cut the roads to the airport and the hotels are emptying',
  ],
  OXB: [
    'a coup attempt overnight has closed the borders',
    'soldiers have surrounded the presidential palace and the airport is closed to scheduled airlines',
    'the last scheduled carrier has suspended flights',
    'a disputed election result has brought gunfire to the capital',
  ],
  TMS: [
    'a coup attempt has closed the airport to scheduled airlines',
    'the only scheduled service to Lisbon has been cancelled for a fortnight',
    'torrential rains have washed out the roads and the power grid',
    'a dengue outbreak has closed regular services',
  ],
  DIL: [
    'riots after a disputed vote have closed the airport to scheduled airlines',
    'flash floods have cut the roads to the capital',
    'a strong earthquake in the Banda Sea has stranded tourists and aid workers',
    'the regional carrier has suspended flights after a runway incursion',
  ],
  BEY: [
    'air strikes near the airport have driven off the foreign carriers',
    'the national carrier has flown its fleet out to Cyprus for safety',
    'the embassy has told every citizen to leave while the airport is still open',
    'a huge blast at the port has filled the hospitals and scheduled seats are sold out',
  ],
  ADA: [
    'a strong earthquake in the south-east has stranded tourists and aid workers',
    'wildfires in the hills have closed the roads to the coast',
    'shelling across the Syrian border has closed the land crossings and scheduled seats are sold out',
    'the Seyhan has flooded the roads to the airport',
  ],
};

/** The crisis lines that fit this airport. */
export const crisisLines = (code: string): string[] => CRISES_AT[code] ?? CRISES;

export const MISSIONS = [
  'for the peacekeeping contingent', 'for the training mission', 'for the stabilisation force', 'for the observer mission',
];

export interface AdhocGroup {
  what: string;
  /** Any client of these kinds books it… */
  kinds: ('tourOperator' | 'agency' | 'corporate' | 'music')[];
  /** …plus these named clients (naming-kit names). */
  clients?: string[];
  pax?: [number, number];
  /** false: narrowbody only. */
  wide?: boolean;
  /** Days before the return leg. */
  back?: [number, number];
  /** Leisure resorts or big cities; `dests` pins a fixed list. */
  dest?: 'leisure' | 'city';
  dests?: string[];
}

// v0.16 the new companies book conferences and incentive groups too; Airbus flies its works shuttle, the oil and gas
// companies their offshore and project crews, the miners their fly-in fly-out rotations.
const CORP = ['Novartis', 'American Express Global Business Travel', 'Airbus', 'Shell', 'Siemens', 'TotalEnergies', 'Maersk', 'Nestlé', 'Eni', 'Equinor'];
const LEISURE_AGENCIES = ['Kuoni Group Travel', 'Hotelplan Group', 'Club Med'];

export const ADHOC_GROUPS: AdhocGroup[] = [
  { what: 'an incentive group', kinds: ['tourOperator'], clients: [...CORP, ...LEISURE_AGENCIES], dest: 'leisure', back: [3, 5] },
  { what: 'a sales conference', kinds: [], clients: CORP, dest: 'city', back: [2, 4] },
  { what: 'a trade-fair delegation', kinds: [], clients: CORP, dest: 'city', back: [2, 4] },
  { what: 'a wedding party', kinds: ['tourOperator'], clients: LEISURE_AGENCIES, pax: [110, 160], wide: false, dest: 'leisure', back: [3, 6] },
  { what: 'a late-booked package group', kinds: ['tourOperator'], pax: [160, 180], dest: 'leisure', back: [4, 7] },
  { what: 'a golf tournament group', kinds: ['tourOperator'], clients: ['Sportsworld Group Travel', ...LEISURE_AGENCIES], pax: [100, 150], wide: false, dest: 'leisure', back: [3, 6] },
  { what: 'a film crew with their kit', kinds: [], clients: ['BBC Studios'], pax: [80, 120], wide: false, back: [4, 7] },
  { what: 'a drama production unit', kinds: [], clients: ['BBC Studios'], pax: [90, 130], wide: false, dest: 'city', back: [4, 7] },
  { what: 'a university choir on tour', kinds: ['tourOperator'], clients: LEISURE_AGENCIES, pax: [90, 140], wide: false, dest: 'city', back: [4, 7] },
  { what: 'a stag-and-hen weekend group', kinds: [], clients: ['Sportsworld Group Travel'], pax: [100, 150], wide: false, dest: 'leisure', back: [2, 3] },
  { what: "an away-final supporters' group", kinds: [], clients: ['Sportsworld Group Travel'], pax: [140, 180], wide: false, dest: 'city', back: [1, 2] },
  { what: 'a race logistics and paddock team', kinds: [], clients: ['Formula 1'], pax: [120, 170], wide: false, back: [4, 5], dests: ['BCN', 'BUD', 'MXP', 'NCE', 'IST', 'MAD', 'VIE'] },
  { what: 'a festival production team', kinds: [], clients: ['Live Nation', 'AEG Presents'], pax: [90, 140], wide: false, dest: 'leisure', back: [3, 5] },
  // v0.16 the new companies' real group work.
  { what: 'an aircraft-works shuttle group', kinds: [], clients: ['Airbus'], pax: [120, 170], wide: false, back: [2, 5], dests: ['HAM', 'MAD', 'BRS', 'TLS', 'SVQ'] },
  { what: 'an offshore project crew', kinds: [], clients: ['Equinor', 'Shell', 'TotalEnergies', 'Eni'], pax: [90, 150], wide: false, back: [3, 7], dests: ['BGO', 'LAD', 'PZU', 'DOH', 'ABJ', 'MPM', 'DAR'] },
  { what: 'a mine fly-in fly-out rotation', kinds: [], clients: ['BHP', 'Rio Tinto'], pax: [120, 170], wide: false, back: [1, 3], dests: ['PER', 'DRW', 'BME', 'ADL', 'BNE'] },
  { what: 'a tour-production and crew charter', kinds: [], clients: ['CAA Touring', 'Semmel Concerts', 'DEAG', 'FKP Scorpio', 'Mojo Concerts', 'Gérard Drouot Productions', 'Everything Is New', 'Doctor Music', 'SJM Concerts', 'Kilimanjaro Live', 'Vivo Concerti'], pax: [90, 150], wide: false, dest: 'city', back: [2, 4] },
];

/** Shrine towns are for pilgrims, not parties. */
const NOT_FOR_GROUPS = ['LDE'];

/** Whether an ad hoc group would plausibly fly to this airport. */
export function groupDestOk(group: AdhocGroup, a: Airport): boolean {
  if (group.dests) return group.dests.includes(a.code);
  if (NOT_FOR_GROUPS.includes(a.code)) return false;
  if (group.dest === 'leisure') return a.tour >= 0.7;
  if (group.dest === 'city') return a.size >= 3 && a.biz >= 0.35;
  return true;
}

export interface GroupBlurb { client: string; what: string; pax: number; from: string; to: string; day: string; back: number | null }
/** v0.12.1 '3 days later', 'the next day' for one. */
export const later = (n: number): string => (n === 1 ? 'the next day' : `${n} days later`);
const groupBack = (x: GroupBlurb, oneWay: string, ret: string) => (x.back === null ? oneWay : ret.replace('{n} days later', later(x.back)));
export const ADHOC_BLURBS: ((x: GroupBlurb) => string)[] = [
  (x) => `${x.client} has ${x.what} of ${x.pax} to fly ${x.from}–${x.to} on ${x.day}${groupBack(x, ', one way (we come back empty)', ', back {n} days later')}. All-in price: we buy the fuel and pay the fees.`,
  (x) => `${x.client} is moving ${x.what} of ${x.pax} from ${x.from} to ${x.to} on ${x.day}${groupBack(x, '; one way, we ferry back empty', ', home {n} days later')}. They want one all-in price: fuel, fees and handling on us.`,
  (x) => `Short notice from ${x.client}: ${x.what}, ${x.pax} passengers, ${x.from}–${x.to} on ${x.day}${groupBack(x, ', one way', ', return {n} days later')}. All-in charter; their group leader will want the seat plan by tomorrow.`,
];

export interface DiasporaBlurb { client: string; dest: string; reason: string; day: string; back: number }
export const DIASPORA_BLURBS: ((x: DiasporaBlurb) => string)[] = [
  (x) => `${x.client} has a full load of families flying home to ${x.dest} ${x.reason}, with heavy bags. Out ${x.day}, back ${later(x.back)}.`,
  (x) => `${x.client} sold every seat to ${x.dest} ${x.reason} in a weekend: families, gifts and boxes of food. Out ${x.day}, back ${later(x.back)}; the bags will weigh out before the seats do.`,
  (x) => `${possessive(x.client)} ${x.dest} charter ${x.reason}: grandparents, children and a hold full of presents. Out ${x.day}, back ${later(x.back)}.`,
];

/** Diaspora routes and reasons per agency; DIASPORA is the fallback. */
/** v0.25 a reason to fly home and when it holds: UTC months 1–12 (departure month), 'eid' for the two Eids (worked out
 *  from the Hajj calendar), none for any time of year. */
export interface DiasporaReason { text: string; months?: number[]; eid?: true }
const SUMMER: DiasporaReason = { text: 'for the summer holidays', months: [6, 7, 8] };
const XMAS: DiasporaReason = { text: 'for Christmas and New Year', months: [12] };
export const DIASPORA_BY_CLIENT: Record<string, { dests: string[]; reasons: DiasporaReason[] }> = {
  'Viagens Abreu': {
    dests: ['OXB', 'TMS', 'LAD', 'SID', 'RAI', 'BVC'],
    reasons: [SUMMER, XMAS, { text: 'for the independence-day celebrations' }, { text: 'for a season of family weddings and baptisms', months: [5, 6, 7, 8, 9] }, { text: 'for Carnival', months: [2, 3] }],
  },
  Corendon: {
    dests: ['ADA', 'ESB', 'ADB', 'CMN'],
    reasons: [SUMMER, { text: 'for Eid with their families', eid: true }, { text: 'for the wedding season back home', months: [6, 7, 8, 9] }, { text: 'for the autumn school break', months: [10, 11] }],
  },
};
export const DIASPORA_REASONS: DiasporaReason[] = [SUMMER, XMAS, { text: 'for a national holiday' }];
/** What they say when no listed reason fits the date. */
export const DIASPORA_ANY = 'to see their families';

/** v0.25 the reasons that fit a departure at `dep` (an August flight is never for Christmas; Eid only in the two weeks
 *  before Eid al-Fitr or Eid al-Adha). Pure. */
export function diasporaReasonsAt(list: DiasporaReason[], dep: number): string[] {
  const m = toDate(dep).getUTCMonth() + 1;
  const y = toDate(dep).getUTCFullYear();
  const eids = [y - 1, y, y + 1].flatMap((yy) => { const h = hajjDates(yy); return [h.arafah - 96 * DAY + 30 * DAY, h.arafah + DAY]; });
  const nearEid = eids.some((e) => dep <= e && dep >= e - 14 * DAY);
  return list.filter((r) => (r.eid ? nearEid : !r.months || r.months.includes(m))).map((r) => r.text);
}

/** Pilgrimage shrines: the airport, the place and what the group brings. */
export const SHRINES: { code: string; place: string; note: string }[] = [
  { code: 'LIS', place: 'Fátima', note: 'with wheelchairs and elderly passengers, in time for the candlelight procession' },
  { code: 'LDE', place: 'Lourdes', note: 'with wheelchairs, volunteer nurses and a few stretcher cases' },
  { code: 'SPU', place: 'Medjugorje', note: 'with a coach over the border waiting at the other end' },
];

/** Ship managers' crew changes: the port (served by this airport) and where seafarers fly from. */
export const SHIP_PORTS: { code: string; port: string }[] = [
  { code: 'AMS', port: 'Rotterdam' }, { code: 'ATH', port: 'Piraeus' }, { code: 'BRU', port: 'Antwerp' }, { code: 'HAM', port: 'Hamburg' },
  { code: 'AGP', port: 'Algeciras' }, { code: 'VLC', port: 'Valencia' }, { code: 'GDN', port: 'Gdańsk' }, { code: 'LPA', port: 'Las Palmas' },
  { code: 'LCA', port: 'Limassol' }, { code: 'MLA', port: 'Marsaxlokk' },
];
export const SEAFARER_HUBS = ['SPU', 'OTP', 'VAR', 'GDN', 'RIX', 'ATH', 'MNL', 'BOM'];

export interface TourBlurb { client: string; n: number; wd: string; first: string; last: string; out: string }
export const TOUR_SERIES_BLURBS: ((x: TourBlurb) => string)[] = [
  (x) => `${x.client}: ${x.n} weekly rotations every ${x.wd}, ${x.first}–${x.last}. Out at ${x.out} local, back the same day; no fuel stops. Paid per rotation with a fuel-escalation clause.`,
  (x) => `${x.client} has sold ${x.n} ${x.wd} departures (${x.first}–${x.last}) and needs the aircraft: out at ${x.out} local, straight back with the returning guests. No fuel stops; paid per rotation, fuel escalation above the index.`,
  (x) => `A ${x.wd} rotation for ${possessive(x.client)} brochure: ${x.n} weeks from ${x.first} to ${x.last}, departing ${x.out} local. Their reps meet every flight, so on-time matters more than catering. Paid per rotation with a fuel clause.`,
];

/** League games stay in the club's country; cup ties and European nights go abroad. 'Short' titles only under 700 km. */
export const SPORT_TITLES_HOME = ['League away day in', 'Away match in', 'Short away trip to'];
export const SPORT_TITLES_ABROAD = ['European night in', 'Cup tie in', 'Continental away leg in'];
/** v0.25 a national team's away trips (football, basketball) and rugby's (the Six Nations and the autumn tests). */
export const SPORT_TITLES_NATIONAL = ['Qualifier in', 'Nations League away in', 'Friendly in'];
export const SPORT_TITLES_BASKETBALL = ['World Cup qualifier in', 'EuroBasket qualifier in'];
export const SPORT_TITLES_RUGBY = ['Six Nations away in', 'Test match in'];
/** Where national teams play away: the capitals (or the national stadium's city) of Europe. */
export const NATIONAL_VENUES = ['LIS', 'MAD', 'CDG', 'BER', 'FCO', 'AMS', 'BRU', 'VIE', 'ZRH', 'CPH', 'OSL', 'ARN', 'HEL', 'DUB', 'LHR', 'GLA', 'CWL', 'WAW', 'PRG', 'BUD', 'OTP', 'SOF', 'ATH', 'IST', 'BEG', 'ZAG', 'LJU', 'SKP', 'TIA', 'KIV', 'RIX', 'TLL', 'VNO', 'MLA', 'LCA', 'KEF', 'BTS'];
/** The Six Nations grounds: Dublin, Twickenham, Murrayfield, Cardiff, the Stade de France and Rome. */
export const SIX_NATIONS = ['DUB', 'LHR', 'EDI', 'CWL', 'CDG', 'FCO'];

/** v0.25 airports in Scotland, Wales and Northern Ireland: their national teams are not England's (all are GB). */
const HOME_NATIONS: Record<string, string> = { EDI: 'SCO', GLA: 'SCO', PIK: 'SCO', ABZ: 'SCO', INV: 'SCO', CWL: 'WAL', BFS: 'NIR', BHD: 'NIR' };

/**
 * v0.25 the national team an airport's city plays for: its country, but England, Scotland, Wales and Northern Ireland
 * apart (the RFU flies to Murrayfield, the FA to Glasgow); in rugby Ireland is the whole island. Pure.
 */
export function nationOf(code: string, country: string, rugby: boolean): string {
  if (country !== 'GB') return country;
  const n = HOME_NATIONS[code] ?? 'ENG';
  return rugby && n === 'NIR' ? 'IE' : `GB-${n}`;
}

/** v0.25 the months (0 = January) national teams play: football's international windows, rugby's Six Nations (Feb–Mar),
 *  summer tours and autumn tests, basketball's qualifying windows. */
export const NATIONAL_MONTHS: Record<'football' | 'rugby' | 'basketball', number[]> = {
  football: [2, 5, 8, 9, 10],
  rugby: [1, 2, 6, 10],
  basketball: [1, 7, 10],
};

/** v0.25 the titles a national team's away trip can carry in that month (0 = January): no Six Nations in August. Pure. */
export function nationalTitles(sport: 'football' | 'rugby' | 'basketball', month: number): string[] {
  if (sport === 'rugby') return month === 1 || month === 2 ? ['Six Nations away in'] : ['Test match in'];
  if (sport === 'basketball') return NATIONAL_MONTHS.basketball.includes(month) ? SPORT_TITLES_BASKETBALL : ['Friendly in'];
  if (month >= 8 && month <= 10) return SPORT_TITLES_NATIONAL;
  return month === 2 || month === 5 ? ['Qualifier in', 'Friendly in'] : ['Friendly in'];
}
/** v0.25 the cities with a top-flight club, per country: a league away day goes to one of these (the airports the
 *  data lacks drop out). Countries not listed take any big enough domestic airport. */
export const LEAGUE_CITIES: Record<string, string[]> = {
  PT: ['LIS', 'OPO', 'FNC', 'PDL', 'FAO'],
  ES: ['MAD', 'BCN', 'BIO', 'SVQ', 'VLC', 'LPA', 'PMI', 'VGO', 'OVD', 'ALC', 'VIT', 'PNA', 'EAS', 'GRO'],
  GB: ['MAN', 'LPL', 'NCL', 'BHX', 'LTN', 'STN', 'LGW', 'LHR', 'EMA', 'LBA', 'BOH', 'GLA', 'EDI', 'ABZ'],
  FR: ['CDG', 'ORY', 'MRS', 'LYS', 'NCE', 'NTE', 'BOD', 'TLS', 'LIL', 'RNS', 'SXB', 'BES'],
  DE: ['MUC', 'DUS', 'FRA', 'HAM', 'BER', 'STR', 'CGN', 'LEJ', 'BRE', 'DTM'],
  IT: ['MXP', 'LIN', 'BGY', 'TRN', 'FCO', 'NAP', 'BLQ', 'FLR', 'VRN', 'GOA', 'CAG', 'PSA', 'BDS', 'VCE'],
  TR: ['IST', 'SAW', 'ESB', 'ADB', 'AYT', 'TZX', 'KYA', 'GZT', 'ASR'],
  GR: ['ATH', 'SKG', 'HER', 'VOL'],
  AT: ['VIE', 'SZG', 'GRZ', 'LNZ', 'INN', 'KLU'],
  HR: ['ZAG', 'SPU', 'RJK', 'OSI'],
  PL: ['WAW', 'KRK', 'KTW', 'POZ', 'GDN', 'WRO', 'SZZ'],
  CZ: ['PRG', 'BRQ', 'OSR'],
  DK: ['CPH', 'AAL', 'BLL', 'AAR'],
  NL: ['AMS', 'EIN', 'RTM', 'GRQ'],
};

/** Departure-time slots that look like real charter schedules (local minutes). */
export const DEP_SLOTS = [6 * 60 + 40, 7 * 60 + 15, 8 * 60 + 5, 9 * 60 + 30, 10 * 60 + 45, 12 * 60 + 10, 13 * 60 + 35, 15 * 60 + 20, 16 * 60 + 50, 18 * 60 + 25];

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Resorts for tour-operator series (narrowbody) and long-haul sun (widebody). */
export const RESORTS_NB = ['TFS', 'LPA', 'FNC', 'SID', 'AYT', 'HER', 'PMI', 'FUE', 'ACE', 'CFU', 'RHO', 'DLM', 'BJV', 'PFO', 'BOJ', 'CHQ', 'KGS', 'MAH', 'OLB', 'BVC'];
/** v0.25 resorts whose charter season is May–October (the Greek islands, Turkey's Aegean coast, the Black Sea,
 *  Sardinia, the Balearics, Dalmatia): no tour series or leisure base there in winter. The Canaries, Madeira, Cape
 *  Verde, Paphos and Antalya fly all year. */
export const SUMMER_ONLY = new Set(['CFU', 'RHO', 'DLM', 'BJV', 'BOJ', 'CHQ', 'KGS', 'MAH', 'OLB', 'HER', 'PMI', 'IBZ', 'JTR', 'ZTH', 'VAR', 'DBV', 'SPU']);
const summerMonth = (t: number) => { const m = toDate(t).getUTCMonth() + 1; return m >= 5 && m <= 10; };
/** A tour series from `start` to `end` can go there: a year-round resort, or a summer one with both ends in May–October. Pure. */
export const resortOpen = (code: string, start: number, end: number): boolean => !SUMMER_ONLY.has(code) || (summerMonth(start) && summerMonth(end));
/** A season base from `from` to `to` can fly there: not a summer-only resort when the term sits mostly in November–April. Pure. */
export const baseDestOpen = (code: string, from: number, to: number): boolean => !SUMMER_ONLY.has(code) || summerMonth((from + to) / 2);
// v0.16 the French Antilles, Barbados, Antigua, Grand Cayman, Mauritius and the Seychelles join the long-haul sun.
export const RESORTS_WB = ['CUN', 'VRA', 'PUJ', 'MBJ', 'PTP', 'FDF', 'BGI', 'ANU', 'GCM', 'MRU', 'SEZ'];

/** Season-base client hubs (DESIGN §5.1.2) and long-haul ones for widebody bases. v0.16: the new airlines' hubs too. */
export const BASE_HUBS_NB = ['HAM', 'DUS', 'DUB', 'ARN', 'ZAG', 'WAW', 'FRA', 'LIS', 'RIX', 'CMN', 'AMM', 'RUH',
  'CDG', 'ORY', 'AMS', 'LHR', 'LGW', 'MAN', 'STN', 'MAD', 'BCN', 'PMI', 'NTE', 'ZRH', 'VIE', 'BRU', 'LUX', 'FCO', 'MXP', 'HEL', 'KEF', 'OSL', 'CPH', 'BUD', 'BEG', 'OTP', 'MLA', 'LCA', 'IST', 'SAW', 'AYT', 'TLV', 'JED'];
export const BASE_HUBS_WB = ['AMM', 'JED', 'GRU', 'JNB', 'YYZ', 'SGN', 'DSS', 'LIM', 'BSB', 'LAD',
  'CDG', 'ORY', 'AMS', 'LHR', 'MAD', 'PMI', 'ZRH', 'FRA', 'FCO', 'MXP', 'HEL', 'KEF', 'OSL', 'CPH', 'IST', 'TLV', 'VIE', 'BRU', 'BEG', 'MAN'];
/** v0.14 the market-presence airlines' hubs (data/naming.ts CLIENT_SEEDS_V014): ordinary market offers only (their
 *  season bases come once we are known in their market). */
export const BASE_HUBS_MARKET = ['LOS', 'ABJ', 'LFW', 'ACC', 'NBO', 'KGL', 'DAR', 'DEL', 'CMB', 'DAC', 'ICN', 'HKG', 'PVG', 'MNL', 'KUL', 'SGN', 'SYD', 'BNE', 'MEL', 'YUL', 'YYC', 'MSP', 'BOG', 'MTY', 'EZE', 'SCL', 'SDQ', 'KWI', 'MCT', 'TUN', 'CAI',
  // v0.16 the new airlines outside Europe (data/naming.ts CLIENT_SEEDS_V016 `market`).
  'AKL', 'NOU', 'PPT', 'RUN', 'POS', 'ADD', 'MRU', 'SEZ', 'SID', 'POM', 'HIR', 'PTY', 'NAS', 'GCM'];

export const CRISIS_AIRPORTS = ['KBL', 'BKO', 'JUB', 'MGQ', 'BGF', 'GOM', 'LAD', 'OXB', 'TMS', 'DIL', 'BEY', 'ADA'];
/** v0.25 repatriations: the crisis airports where a state has many citizens (language, history, diaspora). */
export const REPAT_TIES: Record<string, string[]> = {
  PT: ['LAD', 'OXB', 'TMS', 'DIL'], FR: ['BKO', 'BGF', 'GOM', 'BEY'], BE: ['GOM'], DE: ['KBL', 'ADA'], NL: ['ADA'], GB: ['KBL'], IT: ['BEY'], ES: ['BKO'],
  // v0.28.1 (East Timor 2006: Australia and New Zealand flew their citizens out of Dili)
  AU: ['DIL'], NZ: ['DIL'],
};
/**
 * v0.28.1 how far a state flies its citizens home on a charter: the player's "Repatriation airlift from Bissau" for New
 * Zealand (16,600 km, to Lisbon) made no sense. A state brings them to its own capital, from a crisis within this reach.
 */
export const REPAT_KM = 9000;
/** The crisis airports a state at `base` would fly its citizens home from: within reach, or its own ties (Portugal and Dili); nearest first. Pure. */
export function repatCrises(base: string): string[] {
  const at = AIRPORT_BY_CODE[base];
  if (!at) return [];
  const ties = REPAT_TIES[at.country] ?? [];
  return CRISIS_AIRPORTS.filter((c) => c !== base && AIRPORT_BY_CODE[c] && AIRPORT_BY_CODE[c].country !== at.country && (distance(base, c) <= REPAT_KM || ties.includes(c)))
    .sort((a, b) => distance(base, a) - distance(base, b));
}
/** v0.25 the share of a full load a small state brings home (fewer citizens abroad). */
export const SMALL_STATES: Record<string, number> = { MT: 0.5, IS: 0.5, LU: 0.5, CY: 0.55, EE: 0.6, LV: 0.65, SI: 0.65, LT: 0.7 };
export const MISSION_AIRPORTS = ['BKO', 'BGF', 'MGQ', 'JUB', 'DJI'];
/**
 * v0.24 where each start base's state really sends its troops (2024–2026 deployments), for its own defence
 * ministry's rotations; the generic missions above stay the rarer pick. Airports not in airports.ts are left out
 * (Pristina for KFOR, Sarajevo for EUFOR, Bratislava for the Slovak eFP).
 * PT [F] the MINUSCA quick reaction force (Bangui) and the NATO forward presence in Romania;
 * ES [F] UNIFIL Sector East (Spain leads it), the NATO battle group in Latvia, EU Atalanta at Djibouti;
 * CZ [F] the NATO battle group in Lithuania; EE [E] UNIFIL; MT [E] UNIFIL with the Italian contingent;
 * LT [E] EU Atalanta vessel protection; LV and BG: KFOR and EUFOR only, so the generic list.
 */
export const HOME_MISSIONS: Record<string, string[]> = {
  PT: ['BGF', 'OTP'], ES: ['BEY', 'RIX', 'DJI'], CZ: ['VNO'], EE: ['BEY'], MT: ['BEY'], LT: ['DJI'],
};
export const DIASPORA = ['OXB', 'TMS', 'LAD', 'SID', 'RAI', 'BVC'];

/** Pre-season tour cities for clubs (widebody). */
export const TOUR_CITIES = ['JFK', 'MIA', 'YYZ', 'ORD', 'IAD', 'PEK', 'HKG', 'SIN', 'NRT', 'BKK', 'DXB', 'GRU', 'LAX'];

// ---------- v0.7.2 contract titles with flavour (UPDATE-0.7.2.md F4) ----------
// Titles say what the work is, never the weekday (that lives in the blurb). Each builder returns '' when it does not
// fit the job (season, airport, body); pickTitle draws one that differs from the client's last title.

export type Season = 'winter' | 'ski' | 'easter' | 'summer' | 'autumn' | 'christmas';
export interface TitleCtx {
  /** The client's full name and short trade name ('TUI Deutschland' → 'TUI'). */
  client: string;
  brand: string;
  from: string;
  to: string;
  fromCity: string;
  toCity: string;
  season: Season;
  /** 'June'. */
  month: string;
  /** Rotations, or days for bases. */
  n: number;
  wide?: boolean;
  /** Mission name (troop rotations), event or type short name. */
  event?: string;
  /** v0.7.2 the mission is peacekeeping ('Peacekeeper rotation for …'). */
  pk?: boolean;
  /** Country adjective of the client ('Portuguese'). */
  nation?: string;
  type?: string;
  /** v0.25 the day of the month it starts (half-term weeks). */
  day?: number;
}

/** Short trade names of clients (the rest keep their name). */
export const BRANDS: Record<string, string> = {
  'TUI Deutschland': 'TUI', 'TUI fly Belgium': 'TUI', Jet2holidays: 'Jet2', 'Jet2.com': 'Jet2', 'Corendon Airlines': 'Corendon',
  'Schauinsland-Reisen': 'Schauinsland', 'Sunwing Vacations': 'Sunwing', 'Abercrombie & Kent': 'A&K', 'Viagens Abreu': 'Abreu',
  'UN Department of Peace Operations (DPO)': 'the UN', 'Novatours': 'Novatours', 'Čedok': 'Čedok',
  // v0.16
  'TUI UK & Ireland': 'TUI', 'TUI Nederland': 'TUI', 'TUI France': 'TUI', 'TUI Nordic': 'TUI', 'TUI Airways': 'TUI', 'Apollo (DER Touristik Nordic)': 'Apollo',
  'International Committee of the Red Cross (ICRC)': 'the ICRC', 'Médecins Sans Frontières (MSF)': 'MSF', 'NATO Support and Procurement Agency (NSPA)': 'NSPA',
  'Portuguese Football Federation (FPF)': 'the FPF', 'Royal Spanish Football Federation (RFEF)': 'the RFEF', 'French Football Federation (FFF)': 'the FFF',
  'German Football Association (DFB)': 'the DFB', 'The Football Association (FA)': 'the FA', 'Italian Football Federation (FIGC)': 'the FIGC',
  'Royal Dutch Football Association (KNVB)': 'the KNVB', 'Irish Rugby Football Union (IRFU)': 'the IRFU', 'Rugby Football Union (RFU)': 'the RFU', 'French Rugby Federation (FFR)': 'the FFR',
  'French Ministry of the Armed Forces': 'the French forces', 'French Ministry for Europe and Foreign Affairs': 'the Quai d’Orsay', 'UK Ministry of Defence': 'the MoD',
  'Australian Department of Defence': 'the ADF', 'New Zealand Defence Force': 'the NZDF', 'Canadian Department of National Defence': 'the Canadian Forces',
};
export const brandOf = (name: string) => BRANDS[name] ?? name.replace(/^The /, '');

/** Ski airports (winter charters Dec–Mar). */
export const RESORTS_SKI = ['SZG', 'INN', 'GVA', 'TRN', 'CMF', 'GNB'];
const CANARIES = ['TFS', 'LPA', 'FUE', 'ACE'];
const MARKETS = ['SZG', 'INN', 'PRG', 'VIE', 'BUD', 'NUE', 'STR', 'KRK', 'ZRH', 'BSL'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** v0.12.1 the calendar month (0–11) of a game minute, local at `airport` when given (a local-midnight start). */
const monthIx = (t: number, airport?: string): number => toDate(airport ? toLocal(airport, t) : t).getUTCMonth();

/** The season of a programme by its first month (ski when Dec–Mar to a ski airport). v0.12.1 `from`: local there. */
export function seasonOf(startUtc: number, to: string, from?: string): Season {
  const m = monthIx(startUtc, from);
  if ((m === 11 || m <= 2) && RESORTS_SKI.includes(to)) return 'ski';
  if (m === 11) return 'christmas';
  if (m === 2 || m === 3) return 'easter';
  if (m >= 4 && m <= 8) return 'summer';
  if (m === 9 || m === 10) return 'autumn';
  return 'winter';
}
export const monthOf = (startUtc: number, airport?: string) => MONTHS[monthIx(startUtc, airport)];

const SEASON_WORD: Record<Season, string> = { winter: 'Winter', ski: 'Ski', easter: 'Easter', summer: 'Summer', autumn: 'Autumn', christmas: 'Christmas' };

/** Missions by airport (real names): who runs them and whether they are peacekeeping. */
export interface Mission { name: string; org: 'UN' | 'EU' | 'AU' | 'NATO'; pk: boolean }
export const MISSION_NAMES: Record<string, Mission> = {
  BGF: { name: 'MINUSCA', org: 'UN', pk: true }, JUB: { name: 'UNMISS', org: 'UN', pk: true }, GOM: { name: 'MONUSCO', org: 'UN', pk: true },
  FIH: { name: 'MONUSCO', org: 'UN', pk: true }, BEY: { name: 'UNIFIL', org: 'UN', pk: true }, LCA: { name: 'UNFICYP', org: 'UN', pk: true },
  SJJ: { name: 'EUFOR Althea', org: 'EU', pk: true }, PRN: { name: 'KFOR', org: 'NATO', pk: true },
  MGQ: { name: 'AUSSOM', org: 'AU', pk: false }, DJI: { name: 'EU Atalanta', org: 'EU', pk: false },
  // v0.24 NATO's forward land forces (HOME_MISSIONS).
  RIX: { name: 'NATO battle group Latvia', org: 'NATO', pk: false }, VNO: { name: 'NATO battle group Lithuania', org: 'NATO', pk: false },
  OTP: { name: 'NATO forward presence Romania', org: 'NATO', pk: false },
};
/** Tour operators that fly long-haul (widebody programmes); Jet2, Novatours, Čedok and Sunweb stay short-haul. */
export const LONGHAUL_BRANDS = ['TUI', 'Corendon', 'Schauinsland', 'Sunwing', 'Abercrombie & Kent',
  // v0.16
  'Club Med', 'DER Touristik', 'alltours', 'Apollo', 'Alpitour', 'Travelplan', 'Soltour', 'Les Voyages de TMR'];
export const longHaulBrand = (name: string) => LONGHAUL_BRANDS.some((b) => brandOf(name).startsWith(b) || name.startsWith(b));
/** "Eurowings'" / "TUI's". */
export const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/**
 * v0.9 (§V.2): a job named with its client once, the client first: 'Corendon · Winter sun to Corfu'. Titles never
 * carry the client (clientless). Pure.
 */
export function jobName(client: string, title: string): string {
  return title.includes(client) || title.includes(brandOf(client)) ? title : `${client} · ${title}`;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * v0.9 (§V.2): the client's name taken out of an offer title (the client is shown on its own): 'Winter sun to Corfu
 * for Corendon' → 'Winter sun to Corfu', "TUI's summer wet lease, Lisbon" → 'Summer wet lease, Lisbon'. Pure.
 */
export function clientless(title: string, client: string): string {
  let t = title;
  for (const n of [...new Set([client, brandOf(client)])].sort((a, b) => b.length - a.length)) {
    if (!n) continue;
    const e = esc(n);
    t = t.replace(new RegExp(`\\s(?:for|to|with) ${e}(?=$|[ ,:(])`), '');
    t = t.replace(new RegExp(`^(?:${esc(possessive(n))}|${e})\\s+`), '');
  }
  t = t.trim();
  if (t.length < 6 || t === title) return title;
  return t[0].toUpperCase() + t.slice(1);
}

export const NATIONS: Record<string, string> = {
  PT: 'Portuguese', ES: 'Spanish', LT: 'Lithuanian', MT: 'Maltese', LV: 'Latvian', CZ: 'Czech', BG: 'Bulgarian', EE: 'Estonian', GB: 'British',
  DE: 'German', FR: 'French', IT: 'Italian', PL: 'Polish', NL: 'Dutch', IE: 'Irish', BE: 'Belgian', AT: 'Austrian', SE: 'Swedish', FI: 'Finnish',
  // v0.16 the new ministries' states.
  NO: 'Norwegian', DK: 'Danish', LU: 'Luxembourg', HU: 'Hungarian', RO: 'Romanian', GR: 'Greek', HR: 'Croatian', AU: 'Australian', NZ: 'New Zealand', CA: 'Canadian', US: 'American',
};

type TitleFn = (x: TitleCtx) => string;
const PEAK = ['June', 'July', 'August'];
/** A British half-term start: February, the last week of May, or October. Pure. */
const halfTerm = (x: TitleCtx) => x.month === 'February' || x.month === 'October' || (x.month === 'May' && (x.day ?? 0) >= 22);
const when = (ok: (x: TitleCtx) => boolean, t: TitleFn): TitleFn => (x) => (ok(x) ? t(x) : '');

export const TITLES: Partial<Record<string, TitleFn[]>> = {
  tourSeries: [
    when((x) => x.season === 'summer', (x) => `Summer programme ${x.fromCity}–${x.toCity}`),
    (x) => `Weekend rotation to ${x.toCity}`,
    (x) => `Flights to ${x.toCity}`,
    when((x) => x.season === 'winter' || x.season === 'autumn' || x.season === 'easter', (x) => `${SEASON_WORD[x.season]} sun to ${x.toCity}`),
    // v0.25 half-term is a week in February, late May or October: a short programme starting then, never July's.
    when((x) => x.nation === 'British' && x.season !== 'ski' && x.n <= 3 && halfTerm(x), (x) => `Half-term charters ${x.fromCity}–${x.toCity}`),
    when((x) => x.nation === 'British' && (x.month === 'July' || x.month === 'August'), (x) => `School holidays to ${x.toCity}`),
    when((x) => x.season === 'easter', (x) => `Easter programme to ${x.toCity}`),
    when((x) => x.season === 'autumn', (x) => `Autumn sun: ${x.toCity}`),
    when((x) => x.season === 'ski', (x) => `Ski charters ${x.fromCity}–${x.toCity}`),
    when((x) => x.season === 'ski', (x) => `Snow programme to ${x.toCity}`),
    when((x) => x.to === 'FAO', () => 'Golf season to Faro'),
    when((x) => CANARIES.includes(x.to) && (x.season === 'winter' || x.season === 'christmas' || x.season === 'autumn'), () => 'Winter sun to the Canaries'),
    when((x) => x.season === 'christmas' && MARKETS.includes(x.to), (x) => `Christmas markets programme ${x.toCity}`),
    when((x) => !!x.wide && longHaulBrand(x.client), (x) => `Long-haul sun to ${x.toCity}`),
    (x) => `Holiday flights ${x.fromCity}–${x.toCity}`,
    (x) => `${x.month} departures to ${x.toCity}`,
    when((x) => x.season !== 'ski', (x) => `${x.toCity} beach programme`),
    (x) => `Brochure flights to ${x.toCity}`,
  ],
  seasonBase: [
    // v0.25 the summer peak is June to August (not a September or October start).
    when((x) => PEAK.includes(x.month), (x) => `Summer peak at ${x.fromCity}`),
    (x) => `Extra capacity at ${x.fromCity}`,
    (x) => `${SEASON_WORD[x.season]} wet lease, ${x.fromCity}`,
    when((x) => PEAK.includes(x.month), (x) => `Holiday peak cover at ${x.fromCity}`),
    (x) => `Base deployment ${x.fromCity}`,
    when((x) => x.n >= 120, (x) => `Year-round capacity at ${x.fromCity}`),
    (x) => `${x.fromCity} wet lease`,
    (x) => `${x.month} capacity at ${x.fromCity}`,
    when((x) => !!x.wide, (x) => `Long-haul capacity from ${x.fromCity}`),
  ],
  aogCover: [
    (x) => `AOG cover at ${x.fromCity}`,
    (x) => `Rescue capacity at ${x.fromCity}`,
    (x) => `Stand-in aircraft at ${x.fromCity}`,
    when((x) => !!x.type, (x) => `AOG cover: a${/^[AEIOU8]/.test(x.type!) ? 'n' : ''} ${x.type} at ${x.fromCity}`),
    (x) => `Short-notice cover at ${x.fromCity}`,
    (x) => `Grounded-jet cover at ${x.fromCity}`,
    (x) => `Schedule cover, ${x.fromCity}`,
    (x) => `Short-notice wet lease, ${x.fromCity}`,
  ],
  troopRotation: [
    when((x) => !!x.event, (x) => `${x.event} troop rotation`),
    when((x) => !!x.nation, (x) => `${x.nation} contingent rotation to ${x.toCity}`),
    when((x) => !!x.event && !!x.pk, (x) => `Peacekeeper rotation for ${x.event}`),
    when((x) => !!x.event, (x) => `${x.event} contingent swap, ${x.toCity}`),
    (x) => `Troop rotation to ${x.toCity}`,
    (x) => `Roulement flights to ${x.toCity}`,
    when((x) => !!x.nation, (x) => `${x.nation} forces to ${x.toCity}`),
  ],
  unRotation: [
    when((x) => !!x.event && !!x.pk, (x) => `Peacekeeper rotation for ${x.event}`),
    when((x) => !!x.event, (x) => `${x.event} troop rotation`),
    (x) => `UN rotation to ${x.toCity}`,
    when((x) => !!x.event, (x) => `${x.event} contingent swap, ${x.toCity}`),
    (x) => `Blue helmets to ${x.toCity}`,
  ],
  repatriation: [
    (x) => (x.n > 1 ? `Repatriation airlift from ${x.fromCity}` : `Repatriation from ${x.fromCity}`),
    (x) => `Evacuation flight${x.n > 1 ? 's' : ''} from ${x.fromCity}`,
    when((x) => !!x.nation, (x) => `Bringing ${x.nation} citizens home from ${x.fromCity}`),
    (x) => `${x.fromCity} assisted departure${x.n > 1 ? 's' : ''}`,
    (x) => `Consular flight${x.n > 1 ? 's' : ''} from ${x.fromCity}`,
  ],
};

/** Up to `tries` draws avoiding the client's last title, then the month appended ("… (June)"). ≤ 60 chars. */
export function pickTitle(r: RngHolder, fns: TitleFn[] | undefined, x: TitleCtx, last: string | undefined, fallback: string, tries = 4): string {
  const pool = (fns ?? []).map((f) => f(x)).filter((t) => t && t.length <= 60);
  if (!pool.length) pool.push(fallback);
  for (let i = 0; i < tries; i++) {
    const t = pool[Math.floor(next(r) * pool.length)];
    if (t !== last) return t;
  }
  const other = pool.find((t) => t !== last);
  return other ?? `${pool[0]} (${x.month})`;
}

/** v0.27 why an airline is short of lift in the peak ('rest of summer' leases, contracts/summerLift.ts): real causes of the 2023–2025 summers. */
export const SUMMER_CAUSES = [
  'their new A321neo deliveries are running months late',
  'engine inspections ground part of their A320neo fleet',
  'their 737 MAX deliveries have slipped past the summer',
  'an aircraft is out longer than planned in heavy maintenance',
  'a pilot shortage leaves aircraft without crews',
  'their summer programme sold above plan',
] as const;

/** v0.27 the cause in the client's own fleet: a 737 airline's late deliveries are 737 MAXs, an Airbus one's A321neos. Pure. */
export function summerCauseFor(cause: string, families: readonly string[] | undefined): string {
  if (!families?.length) return cause;
  if (/737/.test(cause) && !families.includes('B737')) return SUMMER_CAUSES[0];
  if (/A32\d/.test(cause) && !families.includes('A320')) return SUMMER_CAUSES[2];
  return cause;
}

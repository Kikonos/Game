// v0.28.1 the departure board's shorthand (the player: "use abbreviations, J instead of business, PAX instead of
// passengers, so more fits"). Airline ops style, read left to right. Pure.

/** Phrase → shorthand, longest phrases first so 'business passengers' wins over 'business'. Whole words, any case. */
const ABBR: [string, string][] = [
  ['premium economy', 'W'],
  ['business class', 'J'],
  ['business passengers', 'J PAX'],
  ['economy passengers', 'Y PAX'],
  ['first class', 'F'],
  ['denied boarding', 'DENIED BRDG'],
  ['crew shortage', 'CREW SHORT'],
  ['crew out of hours', 'CREW OUT OF HRS'],
  ['out of hours', 'OUT OF HRS'],
  ['first officers', 'FO'],
  ['first officer', 'FO'],
  ['cabin crew', 'CC'],
  ['back in service', 'BACK IN SVC'],
  ['goes home early', 'HOME EARLY'],
  ['go home early', 'HOME EARLY'],
  ['is missing', 'SHORT'],
  ['are missing', 'SHORT'],
  ['off sick', 'SICK'],
  ['route changed', 'RTE CHANGED'],
  ['decision waiting', 'DECISION'],
  ['proposal sent to', 'PROPOSAL →'],
  ['thank-you letter', 'THANKS'],
  ['from tomorrow', 'FROM TMRW'],
  ['for lease', 'FOR LEASE'],
  ['is below zero', '< 0'],
  ['below zero', '< 0'],
  ['business', 'J'],
  ['economy', 'Y'],
  ['passengers', 'PAX'],
  ['passenger', 'PAX'],
  ['downgraded', 'DOWNGR'],
  ['delayed', 'DLY'],
  ['delay', 'DLY'],
  ['cancelled', 'CNL'],
  ['diverted', 'DIV'],
  ['departed', 'DEP'],
  ['arrived', 'ARR'],
  ['landed', 'LDG'],
  ['positioning', 'POSN'],
  ['captains', 'CPT'],
  ['captain', 'CPT'],
  ['pursers', 'PUR'],
  ['purser', 'PUR'],
  ['maintenance', 'MX'],
  ['aircraft', 'ACFT'],
  ['contract', 'CTR'],
  ['contracts', 'CTR'],
  ['proposal', 'PROP'],
  ['tomorrow', 'TMRW'],
  ['today', 'TDY'],
  ['minutes', 'MIN'],
  ['hours', 'HRS'],
  ['booked', 'BKD'],
  ['and', '&'],
];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RE = new RegExp(`(?<![\\p{L}\\p{N}-])(${ABBR.map(([k]) => esc(k)).join('|')})(?![\\p{L}\\p{N}-])`, 'giu');
const MAP = new Map(ABBR.map(([k, v]) => [k, v]));

/** The board's shorthand for a line: phrases swapped, 'N crew' counts kept, separators tightened. Upper case. */
export function boardAbbr(text: string): string {
  return text
    .replace(RE, (m) => MAP.get(m.toLowerCase()) ?? m)
    // Leading 'The ' and 'A ' carry nothing on a board.
    .replace(/^(the|a|an) /i, '')
    .replace(/\s*·\s*/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .toUpperCase();
}

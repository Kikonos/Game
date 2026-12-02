// v0.26 (player, Funchal: "Crew needs qualification to fly there", expected "Training required") Category C
// aerodromes: EASA AMC1 ORO.FC.105(b)(2);(c) "Route and aerodrome competence" sorts aerodromes A (standard), B (a
// non-standard approach, terrain or weather: a briefing or self-briefing) and C (more than B: the commander is briefed
// and visits it as an observer and/or trains in a flight simulator approved for it, and certifies it before
// operating there). Each operator lists its own; these are the ones the European operators list as C (SKYbrary
// aerodrome pages, operator route manuals, the airports' own notices). The ones in this game:

/** Category C aerodromes and why (plain words), by IATA code. */
export const CAT_C: Readonly<Record<string, string>> = {
  // Madeira: gusts and wind shear off the mountains, a runway built out over the sea; wind limits close it often.
  FNC: 'gusts and wind shear off the mountains, a runway on stilts by the sea',
  // Innsbruck: a curving valley approach between 3,000 m peaks, missed approach against terrain.
  INN: 'a valley approach between mountains',
  // Kathmandu: 1,338 m high in a bowl of hills, a steep offset approach.
  KTM: 'high ground all round, a steep offset approach',
  // La Paz El Alto: 4,061 m, the highest international airport: thin air, long take-off runs.
  LPB: '4,061 m high: thin air, long take-off runs',
  // Cusco: 3,310 m in a narrow valley, a one-way approach, morning flights only in practice.
  CUZ: '3,310 m high in a narrow valley',
};

export const isCatC = (code: string): boolean => Object.prototype.hasOwnProperty.call(CAT_C, code);

/**
 * The qualification (AMC1 ORO.FC.105(c), Category C): a briefing and a session in a flight simulator with the
 * aerodrome's model: one day, about $4,000 (a full-flight simulator session with an instructor runs $3–5K).
 */
export const CAT_C_QUAL = { days: 1, cost: 4000 } as const;

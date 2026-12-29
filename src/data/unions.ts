// Crew unions by country (pilots, cabin crew): who the player's own crew sit with, and who walks out at a client.
// v0.30.10 the player's unions follow the home base's country (report bmxlmwonu9ov8: a Maltese airline was told
// its crew sat with Portugal's SPAC and SNPVAC). A country not listed gets plain names.

export const UNIONS: Record<string, [string, string]> = {
  DE: ['Vereinigung Cockpit', 'UFO'], PT: ['SPAC', 'SNPVAC'], ES: ['SEPLA', 'USO'], IE: ['IALPA', 'Fórsa'], FR: ['SNPL', 'SNPNC'],
  IT: ['ANPAC', 'Filt-CGIL'], GB: ['BALPA', 'Unite'], NL: ['VNV', 'FNV Cabine'], BE: ['BeCA', 'CNE'], SE: ['the Swedish pilots\' union', 'Unionen'],
  DK: ['the Danish pilots\' union', 'CAU'], NO: ['Norsk Flygerforbund', 'Parat'], GR: ['the pilots\' union', 'the cabin crew union'], PL: ['ZZPK', 'the cabin crew union'],
  MT: ['ALPA Malta', 'the Union of Cabin Crew'],
};

const PLAIN: [string, string] = ['the pilots\' union', 'the cabin crew union'];

/** The player's crew unions [pilots, cabin crew], by the home base's country. */
export const homeUnions = (country: string | undefined): [string, string] => (country && UNIONS[country]) || PLAIN;

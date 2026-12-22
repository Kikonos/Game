// v0.17.2 the player's bug reports we have fixed, by report id (Menu › Bug reports: the id each report was saved with,
// as the export carries it): the version that fixed it and what we did, in a line. A report whose fix is in the
// version installed reads "Fixed in v0.17.2: …" in the list, is left out of the next Export all, and is deleted from
// the device 7 days later (or at once with Delete fixed). scripts/bugs.ts marks these as known.
// v0.23.1 deleted when the game opens (bugReports.ts cleanReportsOnOpen), with a toast; Bug reports › Cleared keeps the
// line of what was done.

export interface FixedReport {
  /** As What's new shows it: 'v0.17.2'. */
  version: string;
  /** What we did, one plain line. */
  what: string;
}

export const FIXED_REPORTS: Record<string, FixedReport> = {
  bmw43m7ejicd6: { version: 'v0.16.4', what: 'an offer for an A320-size aircraft only lets you pick aircraft of that size, not the A330.' },
  bmw441ihle8id: { version: 'v0.16.4', what: 'the in-flight rest plan covers only the flight it is for, not an earlier leg in the same duty.' },
  bmw44a4117o4o: { version: 'v0.16.4', what: 'standby no longer counts against morale, and the resignation line reads properly.' },
  bmw44mdbp2mte: { version: 'v0.16.4', what: 'a short flight gets two pilots; extra pilots only when the day needs them.' },
  bmw44wenpden7: { version: 'v0.16.4', what: 'an aircraft left away from home gets a ferry and a crew to bring it back.' },
  bmw5r4e4p6hpq: { version: 'v0.17.2', what: 'crew ride our own empty legs home (straight on from the gate, or after their rest) instead of an airline ticket.' },
  bmw5r8e3ggrqs: { version: 'v0.17.2', what: 'crew stay on a long-term base for the whole rotation you set; leave is moved after it, and only a real limit or reason sends them home early.' },
  bmw6lnjpzbdkk: { version: 'v0.17.2', what: 'the check dialog says when the aircraft goes back (with the year), lets you book a C-check due before that, and near a return weighs the ways with costs and a recommendation.' },
  bmw7ok0qk9kju: { version: 'v0.18.1', what: 'the 14 h rest is the EASA minimum after crossing 4+ time zones; the trip now shows the layover and why, check-in, departure and arrival in local time, and the boarding passes on a deadhead day.' },
  bmw7oluxn4np: { version: 'v0.18.1', what: 'leave comes from a yearly allowance (30 days in Portugal), asked for in blocks of one to two weeks and approved by your rules or by you in Crew › Leave.' },
  bmw7oqp9afm2l: { version: 'v0.18.1', what: 'the roster comes out on the 15th for the whole next month; until then the month reads "Roster out on 15 …".' },
  bmw7ov4ikfs1o: { version: 'v0.18.1', what: 'flown duties keep their flights and numbers on the calendar; older ones show their sectors and block.' },
  bmw7p4brbit4x: { version: 'v0.18.1', what: 'the Ladder cards have room, three calm parts and a gauge for what they still need.' },
  bmw7p747salao: { version: 'v0.18.1', what: 'Return early and the other aircraft actions sit in two even rows; no empty space beside a leased-out aircraft.' },
  bmw8f0f2wfmde: { version: 'v0.18.3', what: 'annual leave starts and ends at home: crew on a tour fly home before their leave, and back out after it if the tour still needs them.' },
  bmw8f32wu6dbb: { version: 'v0.18.3', what: '"Days off" only lowers morale when a month falls below the legal minimum; a day off moved is "Day off moved"; days off at a hotel no longer count against morale, and annual leave lifts morale for a few months.' },
  bmw8fl4ddjfay: { version: 'v0.18.3', what: 'the spare captain and purser at a far base stand by at the hotel instead of flying, and a short day flies with two pilots; the flight sheet lists the flight crew first.' },
  bmw8gfbgud6o6: { version: 'v0.18.3', what: 'a delay that broke one flight\'s in-flight rest plan no longer raises "crew out of hours" on the set\'s later flights; the Details list stays inside its card.' },
  bmwalwl3kkqo9: { version: 'v0.19.5', what: 'the range circles are a globe again, zoomed to the range: the whole range fits inside the circle, with no blank band and no boundary running off the edge.' },
  bmwb9xd836zep: { version: 'v0.20.1', what: 'Finance › The bank is one aligned list: a plain line under each name, the number on the right, details on tap and one main button.' },
  bmwba4v0r3aj: { version: 'v0.20.1', what: 'Crew › Utilisation has a Measures in place card: who is on unpaid leave, furlough or under notice by rank and aircraft, until when and what it saves a month, with the names on tap.' },
  bmwbb036sdk6l: { version: 'v0.20.1', what: 'the offer dialog only suggests a sub-lease when it really makes room for the job, says plainly what else still blocks the aircraft, and the sub-lease dialog warns before you pay for one that will not help on its own.' },
  bmwbiobsokzf4: { version: 'v0.21', what: 'a stop can now be a real stopover: some passengers get off, others get on, others stay on. Build your own route shows "Fuel stop only" and "Stopover" side by side with the pros and cons, and a fuel stop can be turned into a stopover.' },
  bmwbir591j4cw: { version: 'v0.21', what: 'Network › Studies lists every study (under way, shelved, launched, run out). A market with a study still good shows "Show study" and a grey "Valid until" instead of a new paid study.' },
  bmwbjlg2n93bp: { version: 'v0.21', what: 'the business case opens with Worth it / Marginal / Not worth it and why, new pictures (money from revenue to result, load against break-even, margin scale), the analyst\'s suggestions with Apply, a network planner to hire, and small "?" marks that answer your questions on tap. Margins were checked against real airlines.' },
  // v0.22.1
  bmwbzgzrejg9v: { version: 'v0.22.1', what: 'after annual leave nobody is flown out days early to a tour that has not begun, only to be sent home again.' },
  bmwc20bgx36j: { version: 'v0.22.1', what: 'approval fees have their own Finance slice, Approvals & audits, instead of Office & sales.' },
  // v0.23
  bmwcx84rmc1t8: { version: 'v0.23', what: 'the spec sheet tiles (range, cruise, take-off weight …) are centred in their squares.' },
  bmwcy1l6r5e6w: { version: 'v0.23', what: 'Crew › Planning › Plan classes: a class planner that groups crew into few, full classes at the quietest time, without breaking the roster.' },
  // v0.23.1
  bmwdgjk45aj1h: { version: 'v0.23.1', what: 'every "?" box opens whole on the screen, beside or above its button when there is no room below (Crew\'s "?" opened off the left edge).' },
  bmwdgkcfg2ur3: { version: 'v0.23.1', what: 'the Up next "?" box opens on top of the map, whole on the screen (it was cut off inside the panel).' },
  bmwdorhy4a9hd: { version: 'v0.23.1', what: 'the map no longer breaks into squares with question marks after zooming out: a map square that fails to show is drawn again at once.' },
  bmwdgq50o8vuy: { version: 'v0.23.1', what: 'Finance: "Where the money went" is now Expenses and "Where the money came from" Income, each with the biggest line first.' },
  bmwdolc94ctrb: { version: 'v0.23.1', what: 'Network has its own screen on the left, between Contracts and Schedule.' },
  bmwdo5trhi3sl: { version: 'v0.23.1', what: 'a finished market study and a route going on sale pop up and pause the game (Settings › Pause for network news turns the pause off).' },
  bmwdnxjlp5jo6: { version: 'v0.23.1', what: 'a running route\'s cabin can be changed in Sales › Cabin (business and economy, or economy only), with seats, passengers, revenue and profit compared first.' },
  bmwdnzq5ab7lk: { version: 'v0.23.1', what: 'the times were checked: Lisbon–Bissau takes about 4 h 20 gate to gate in the game, close to the real timetables, so they stay.' },
  bmwdp7pj1ebdw: { version: 'v0.23.1', what: 'checked, and it is realistic: in ACMI the operator pays for maintenance. With older 757s, maintenance and its reserves are your biggest cost, about 30 % of spending; newer aircraft cost less.' },
  // v0.27.2 the six reports of the 30 Nov export: fixed in v0.24 and v0.26 but never listed here, so they were not cleared.
  bmwfaqym763ac: { version: 'v0.26', what: 'Funchal, Innsbruck, Kathmandu, La Paz and Cusco need a qualified captain: a simulator day (about $4,000) is booked when you sign.' },
  bmwfcoyq86eiv: { version: 'v0.24', what: 'an overflow job only asks for the aircraft the airline really flies, so Virgin Atlantic work is widebody on long sectors.' },
  bmx0qtc99j5b6: { version: 'v0.26', what: 'on iPad the page no longer zooms in on a double tap or a pinch outside the map.' },
  bmx3oeqdq4853: { version: 'v0.26', what: 'positioning further than two fuel stops flies as ferry days (Lisbon to Honiara on a 737), and a job that cannot be reached says why.' },
  bmx3ohcwu5cft: { version: 'v0.26', what: 'far fewer late payers: about 9 in 10 airline invoices are paid on time, and offers show the client\'s pay record.' },
  bmx3or06e96pn: { version: 'v0.26', what: 'planning classes no longer brings the same pop-up and chime again and again.' },
  // v0.27.1 and v0.27.2: the 4 Dec 2028 export (49 reports).
  bmx50jutsduck: { version: 'v0.27.1', what: 'a lease return booked months away no longer blocks offers that end well before it.' },
  bmx50lphd7rhm: { version: 'v0.27.1', what: 'a lease return booked months away no longer blocks offers that end well before it.' },
  bmx4ytzkleq3d: { version: 'v0.27.2', what: 'an aircraft on the ground (AOG) can be swapped for another type the client takes, for the first legs only. The repaired aircraft then flies to the rest.' },
  bmx505vltgk37: { version: 'v0.27.2', what: 'an AOG cover job is a one-off: it no longer comes back as repeat work weeks later.' },
  bmx875499i5t9: { version: 'v0.27.2', what: 'an aircraft in our proposal for a job shows "in talks" on the Schedule, and other offers say it is held until you decline.' },
  bmx87gq95dtji: { version: 'v0.27.2', what: 'moving a trip no longer says the aircraft goes back to its lessor when the return is months away.' },
  bmx87mbgslacs: { version: 'v0.27.2', what: 'Sub-lease › Pick days lists every day left, by week, with one switch for a whole week.' },
  bmx88grky7uf1: { version: 'v0.27.2', what: 'Crew › Planning has its old cards back: sets needed, complete now, with joiners and the role table.' },
  bmx88nc3j55xw: { version: 'v0.27.2', what: 'Airport training (Cat C) books many captains at once, each on a free simulator day. Open it from Crew › Planning, Select or a crew alarm.' },
  // Self-checks: the set's reserve purser at the tour station was read as "in the wrong place".
  bmx4zinv3du1g: { version: 'v0.27.2', what: 'a reserve standing by at the tour station is no longer "in the wrong place" for the leg back from another airport.' },
  bmx4zizqv6c86: { version: 'v0.27.2', what: 'a reserve standing by at the tour station is no longer "in the wrong place" for the leg back from another airport.' },
  bmx4zwplf9zwq: { version: 'v0.27.2', what: 'a reserve standing by at the tour station is no longer "in the wrong place" for the leg back from another airport.' },
  bmx503uyd88zh: { version: 'v0.27.2', what: 'a reserve standing by at the tour station is no longer "in the wrong place" for the leg back from another airport.' },
  bmx888jtb2pvr: { version: 'v0.27.2', what: 'a reserve standing by at the tour station is no longer "in the wrong place" for the leg back from another airport.' },
  bmx888yvg2baq: { version: 'v0.27.2', what: 'a reserve standing by at the tour station is no longer "in the wrong place" for the leg back from another airport.' },
  bmx88eoiniikw: { version: 'v0.27.2', what: 'a reserve standing by at the tour station is no longer "in the wrong place" for the leg back from another airport.' },
  bmx4r78sl547h: { version: 'v0.27.2', what: 'checked: held back rightly. The roster crewed the flight itself.' },
  bmx4yr4inby89: { version: 'v0.27.2', what: 'checked: held back rightly. The flight flew, and the next ticket moved two hours later for the rest.' },
  bmx4z4ewq6it1: { version: 'v0.27.2', what: 'checked: held back rightly. The crew were legal.' },
  bmx4zlwqshj2c: { version: 'v0.27.2', what: 'checked: held back rightly. The roster freed the captain from a later trip and the flight flew.' },
  // Crew alarms, checked again on this version.
  bmx4yu26p7o2d: { version: 'v0.27.2', what: 'checked: this version no longer rings it days ahead. The roster asks the crew member on a day off itself.' },
  bmx4yu2end7xb: { version: 'v0.27.2', what: 'checked: this version no longer rings it days ahead. The roster asks the crew member on a day off itself.' },
  bmx4yxlzpgwm4: { version: 'v0.27.2', what: 'checked: this version no longer rings it days ahead. The roster asks the crew member on a day off itself.' },
  bmx504db53qyr: { version: 'v0.27.2', what: 'checked: this version no longer rings it days ahead. The roster asks the crew member on a day off itself.' },
  bmx4zlwu3ggy6: { version: 'v0.27.2', what: 'checked: right. Bamako was closed, so crew could only ride our own flight in.' },
  bmx4zlxam5dt4: { version: 'v0.27.2', what: 'checked: right. Bamako was closed, so crew could only ride our own flight in.' },
  bmx4znh8qhy5p: { version: 'v0.27.2', what: 'checked: right. Bamako was closed, so crew could only ride our own flight in.' },
  bmx4znnkwd0bx: { version: 'v0.27.2', what: 'checked: right. Bamako was closed, so crew could only ride our own flight in.' },
  bmx4zodgd1snv: { version: 'v0.27.2', what: 'checked: right. Bamako was closed, so crew could only ride our own flight in.' },
  bmx4zromderjv: { version: 'v0.27.2', what: 'checked: right. Marrakesh was closed after the earthquake, so crew could only ride our own flight in.' },
  bmx4zrrmyifnh: { version: 'v0.27.2', what: 'checked: right. Marrakesh was closed after the earthquake, so crew could only ride our own flight in.' },
  bmx50178aadm3: { version: 'v0.27.2', what: 'checked: right when it rang. The roster crewed it before departure.' },
  bmx502h2odtn4: { version: 'v0.27.2', what: 'checked: right when it rang. The roster crewed it before departure.' },
  bmx504d8y5acn: { version: 'v0.27.2', what: 'checked: right when it rang. The roster crewed it before departure.' },
  bmx504db5d8vu: { version: 'v0.27.2', what: 'checked: right when it rang. The roster crewed it before departure.' },
  bmx509uygcr8o: { version: 'v0.27.2', what: 'checked: right. The captain needed a longer rest because his ride in counts as duty.' },
  bmx509y083hym: { version: 'v0.27.2', what: 'checked: right. The captain needed a longer rest because his ride in counts as duty.' },
  bmx50gb5l8gx0: { version: 'v0.27.2', what: 'checked: right when it rang. The crew were 2 minutes short of rest. The roster crewed it before departure.' },
  bmx878cjej0tp: { version: 'v0.27.2', what: 'checked: right. The free captains in Lisbon were busy or due for rest after a trip across time zones.' },
  bmx87ygib5xb9: { version: 'v0.27.2', what: 'checked: right. The free captains in Lisbon were busy or due for rest after a trip across time zones.' },
  bmx880rqobfta: { version: 'v0.27.2', what: 'checked: right. The crew\'s day would have run 12:15 against an 11:00 limit, and no other crew could get there.' },
  bmx88fd8i321r: { version: 'v0.27.2', what: 'checked: right. No free captain was qualified for Funchal. The card now has Train for Funchal.' },
  bmx88fddlcxog: { version: 'v0.27.2', what: 'checked: right. No free captain was qualified for Funchal. The card now has Train for Funchal.' },
  bmx88fddli54q: { version: 'v0.27.2', what: 'checked: right. No free captain was qualified for Funchal. The card now has Train for Funchal.' },
  bmx88fh5ybwx9: { version: 'v0.27.2', what: 'checked: right. No free captain was qualified for Funchal. The card now has Train for Funchal.' },
  bmx88fyk0i6cl: { version: 'v0.27.2', what: 'checked: right. No free captain was qualified for Funchal. The card now has Train for Funchal.' },
  bmx88gsvwbdai: { version: 'v0.27.2', what: 'checked: right. No free captain was qualified for Funchal. The card now has Train for Funchal.' },
  bmx9j4h1thma6: { version: 'v0.27.3', what: 'a lease return more than 6 months away no longer blocks re-registering the aircraft.' },
  bmx9j7d1keoq3: { version: 'v0.27.3', what: 'checked: right. No free crew rated on the type could reach Ouagadougou in time.' },
  bmx9j7rm921fm: { version: 'v0.27.3', what: 'checked: right. No free crew rated on the type could reach Ouagadougou in time.' },
  bmx9j9y8hg88k: { version: 'v0.27.3', what: 'checked: right. The free captain could not fly home in time to rest before his Lagos trip.' },
  bmx9ja0kg9e5j: { version: 'v0.27.3', what: 'checked: right. The captain in Brussels was due his weekly rest.' },
  bmx9jetwc2nl6: { version: 'v0.27.3', what: 'a first officer\'s flight home from Iqaluit now waits for his full rest, so he can take the flight.' },
  bmx9jffx75w0: { version: 'v0.27.3', what: 'a first officer\'s flight home from Iqaluit now waits for his full rest, so he can take the flight.' },
  bmx9jeja2k5my: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jgeyc2nl6: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jhpsn6n24: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jqu3y59m2: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jqu633l4g: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jrivwjkvx: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jrogpgguc: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jsyorj7xz: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jsyqw77l5: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9jt5kcdm0a: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmx9juhij5hkp: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxa847h55avj: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxa856h7m7x: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxa856j8kezi: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxa85rx43gs4: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxa85zzsjrzx: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxa86a9ydhq3: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxa88kt676wu: { version: 'v0.27.3', what: 'the Melbourne crew base for the Jetstar lease now starts with the first flights, so crews stay there on tours. The sub-charters and days off it cost are refunded.' },
  bmxcb9rrlb4ai: { version: 'v0.28.1', what: 'repatriation and troop flights now leave from the country that asks for them, to crises near it.' },
  bmxddiqjtjezv: { version: 'v0.28.1', what: 'the clash list on a scheduled route folds when it is long, with a count of each choice.' },
  bmxddvr6egmmy: { version: 'v0.28.1', what: 'the Programme on an offer or contract shows the flight time of each leg.' },
  bmxddpugr77h7: { version: 'v0.28.1', what: 'the board at the top has no time and uses short airline words, so more fits.' },
  bmxddr4k2ixvu: { version: 'v0.28.1', what: 'the coloured dots by the board are gone, the words get the room.' },
  bmxde15t216g: { version: 'v0.28.1', what: 'a crew shortage or AOG shows on the board with its aircraft (no PAUSED chip), and that aircraft leads the strip under the map.' },
  bmxde3sg2jwcc: { version: 'v0.28.1', what: 'Crew Planning cards are compact again.' },
  bmxdft2sb549q: { version: 'v0.28.1', what: 'CS-TEC no longer waits at Douala for a reserve at home. Its sub-charters are given back.' },
  bmxdfvyzn7o58: { version: 'v0.28.1', what: 'CS-TEC no longer waits at Douala for a reserve at home. Its sub-charters are given back.' },
  bmxdjji5q2nlf: { version: 'v0.28.2', what: 'Negotiate can ask the client for new dates, and an aircraft that fits on moved dates says so.' },
  bmxdjkdinklj5: { version: 'v0.28.2', what: 'the Schedule has page arrows and a date to tap to jump to any day.' },
  bmxdjlzs6501o: { version: 'v0.28.2', what: 'the board is a full row of flaps, each letter turning to its new one.' },
  bmxdjmuxk700f: { version: 'v0.28.2', what: 'Ops panels keep their size and place, so nothing flickers.' },
  bmxdkx545gxwm: { version: 'v0.28.3', what: 'route conflicts and capacity leases open fast, even with many trips in the way.' },
  bmxdmzux32x98: { version: 'v0.28.3', what: 'a long list of trips in the way folds to three, with a tap to show all.' },
  bmxfz1a04ef0v: { version: 'v0.28.3', what: 'you always hear when lessors answer a request, even with market alerts off.' },
  bmxgxr4y1be9d: { version: 'v0.28.3', what: 'the Antarctic expeditions client only asks for polar flights.' },
  bmxgxup2yfy5k: { version: 'v0.28.3', what: 'the crew calendar shows where each person really spent past days.' },
  bmxgy3h571jua: { version: 'v0.28.3', what: 'a two-class job takes a three-class aircraft as it is, with no refit.' },
  bmxgy504betbn: { version: 'v0.28.3', what: 'On station cards on the Crew screen draw as cards again.' },
  bmxi1b1w24vte: { version: 'v0.29', what: 'the crew warnings in Crew > People are one short line each. Tap ? for the full card.' },
  bmxiyuo6848r6: { version: 'v0.29', what: 'every A380 has bunks for pilots and cabin crew, and the crew rest tab says when that is already the best.' },
  bmxiyxh94fe6d: { version: 'v0.29', what: 'the A380 has one three-class cabin, 14F/76J/427Y. Aircraft on the old near copies move to it at no cost.' },
  bmxkazb4aet70: { version: 'v0.30', what: 'the crew warning on the Crew screen matches Planning, fits on one line, and has a ? that says why.' },
  bmxkb2ckscu3t: { version: 'v0.30', what: 'everyone has a staff number in order of joining, and Crew › People finds them by it.' },
  bmxkpj5gvkaz4: { version: 'v0.30', what: 'crew limits: a long rest value no longer covers its label. The flight it leads to shows under the bar.' },
  bmxkpmv7s7vcn: { version: 'v0.30', what: 'grades come only from what is on file. New crew show New until they have flown enough. Pilots have no Service score.' },
  bmxkpujhafabz: { version: 'v0.30', what: 'the Checks box opens next to its button and stays on the screen.' },
  bmxkpiknz3ibf: { version: 'v0.30', what: 'an empty move with several stops keeps its crew once its first leg can no longer change.' },
  bmxkpikje7gvu: { version: 'v0.30', what: 'fixed with CVE1729: the empty move keeps its crew, so the tour crew are no longer stranded.' },
  bmxkpk0aiofv: { version: 'v0.30', what: 'fixed with CVE1729: the Auckland pilots are no longer sent to Darwin, so NZ741 keeps its pilots.' },
  bmxkpk5496ji1: { version: 'v0.30', what: 'fixed with CVE1729: the Auckland pilots are no longer sent to Darwin, so NZ741 keeps its pilots.' },
  bmxkpksybg8jk: { version: 'v0.30', what: 'fixed with CVE1729: the Auckland pilots are no longer sent to Darwin, so NZ741 keeps its pilots.' },
  bmxkph4uh2mw6: { version: 'v0.30', what: 'no more false "crew out of hours" alarm while a delay is being worked out. KQ2020 had legal crew.' },
  bmxkq3xl3blcm: { version: 'v0.30', what: 'checked: right. A command course took the first officer off their trip. The alarm now says so and what to do.' },
  // Older v0.28.2 crew alarms, looked at in v0.28.3, cleared now.
  bmxewiy0afs4f: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxewkhr8iqv7: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxfeiljlbl8i: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxfey32t91bc: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxfey3ua38v4: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff04a4kkbz: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff1chjb54g: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff3hngilvn: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff5207f8wp: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff8mkx6uhe: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff8mrnb5y4: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff8qzh9vaj: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff8v7n3njr: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff9i5alebz: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff9iaycamx: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxff9iilfn0u: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxffa5pvifh0: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxffa6kbkxc0: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxffa6lu7wz4: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxffahpldwj9: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxffakgndffu: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  bmxfy4via529v: { version: 'v0.30', what: 'checked: an older v0.28.2 alarm, looked at and fixed in v0.28.3.' },
  // v0.30.4 the player's reports of 18 Dec.
  bmxtir92p44p1: { version: 'v0.30.4', what: 'Cabin crew already flying for us take 4 days on a new type (2 on a similar one), was 8.' },
  bmxtisfv8g717: { version: 'v0.30.4', what: 'A second booking on the same course and days joins the class: one A380 cabin class, not two.' },
  bmxtiw9npmt1: { version: 'v0.30.4', what: 'Crew booked onto a class count on the new fleet from booking: the A380 pursers show.' },
  bmxtj1r4k5tj4: { version: 'v0.30.4', what: 'Crew booked onto a class count on the new fleet from booking, in green under Converting.' },
  bmxtjm1oz56rk: { version: 'v0.30.4', what: 'Planning shows when hires join and who leaves, booking warns when it takes most of a fleet’s pilots, and the cards no longer slide sideways.' },
  bmxx7xbllf1k1: { version: 'v0.30.6', what: 'The A380’s empty leg to Jeddah is no longer stopped for the AOC, so it keeps its pilots. The losses were given back.' },
};

/** 'v0.17.2' → [0, 17, 2]. Pure. */
const parts = (v: string): number[] => v.replace(/^v/, '').split('.').map((x) => Number(x) || 0);

/** a ≤ b for versions 'v0.16.4' / 'v0.17'. Pure. */
export function versionAtMost(a: string, b: string): boolean {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0;
  }
  return true;
}

/** The fix for report `id` when it is in version `installed` (else null). Pure. */
export function fixedIn(id: string, installed: string): FixedReport | null {
  const f = FIXED_REPORTS[id];
  return f && versionAtMost(f.version, installed) ? f : null;
}

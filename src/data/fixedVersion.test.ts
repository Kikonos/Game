// v0.27.3 the player: "a lot of bug reports, the auto-delete isn't working". The game deletes a report when its fix
// version is at or below the version installed, read from What's new (CURRENT.version). v0.27.1 and v0.27.2 shipped
// with What's new still at v0.27, so every v0.27.1 and v0.27.2 fix looked not yet installed and nothing was deleted.
// Every release must carry a What's new entry at least as new as each fix it lists.

import { describe, expect, it } from 'vitest';
import { FIXED_REPORTS, fixedIn, versionAtMost } from './fixedReports';
import { CURRENT } from './whatsNew';

describe('fixed reports are deleted by the version that ships them', () => {
  it('no fix is listed for a version newer than the one installed', () => {
    const ahead = Object.entries(FIXED_REPORTS).filter(([, f]) => !versionAtMost(f.version, CURRENT.version)).map(([id, f]) => `${id} ${f.version}`);
    expect(ahead, `What's new is at ${CURRENT.version}`).toEqual([]);
  });
  it('every listed fix counts as fixed in this build', () => {
    for (const id of Object.keys(FIXED_REPORTS)) expect(fixedIn(id, CURRENT.version), id).not.toBeNull();
  });
});

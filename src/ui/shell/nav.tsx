// The left rail's screens (Shell.tsx), on their own so the favourites and search read them without a cycle.

import { Building2, CalendarRange, FileSignature, Globe2, Inbox as InboxIcon, MonitorDot, Plane, Route, Users, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Tab } from '../store';

export const NAV: { tab: Tab; label: string; short: string; icon: ReactNode }[] = [
  { tab: 'map', label: 'Ops Map', short: 'Map', icon: <Globe2 /> },
  // v0.27.4 the operations control centre and its maintenance tab (the player's "OCC" and "MCC").
  { tab: 'ops', label: 'Ops', short: 'Ops', icon: <MonitorDot /> },
  { tab: 'contracts', label: 'Contracts', short: 'Contracts', icon: <FileSignature /> },
  // v0.23.1 our scheduled routes on their own screen, under Contracts (report bmwdolc94ctrb).
  { tab: 'network', label: 'Network', short: 'Network', icon: <Route /> },
  { tab: 'schedule', label: 'Schedule', short: 'Schedule', icon: <CalendarRange /> },
  { tab: 'crew', label: 'Crew', short: 'Crew', icon: <Users /> },
  { tab: 'fleet', label: 'Fleet', short: 'Fleet', icon: <Plane /> },
  { tab: 'finance', label: 'Finance', short: 'Finance', icon: <Wallet /> },
  { tab: 'company', label: 'Company', short: 'Company', icon: <Building2 /> },
  { tab: 'inbox', label: 'Inbox', short: 'Inbox', icon: <InboxIcon /> },
];

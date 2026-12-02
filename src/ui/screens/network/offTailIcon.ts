// v0.26 why a route's rotation is not on its series' chosen aircraft, as one icon (the route page and the Schedule).

import { Ban, Briefcase, Clock, Handshake, Pin, RefreshCw, Shuffle, TriangleAlert, Wrench } from 'lucide-react';
import type { OffTailCode } from '../../../engine/network/tail';

export const OFF_ICON: Record<OffTailCode, typeof Wrench> = { kept: Pin, maint: Wrench, aog: TriangleAlert, job: Briefcase, route: Shuffle, out: Ban, soon: Clock, subKept: Handshake, free: RefreshCw };

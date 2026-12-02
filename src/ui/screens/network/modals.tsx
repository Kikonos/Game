// v0.19 the Network dialogs in their own chunk (loaded the first time one opens): the route page, the launch wizard
// and the rotation move.

import '../../../styles/acmi/v019.css';
import { RotationMoveModal } from '../../modals/RotationMoveModal';
import type { ModalSpec } from '../../store';
import { LaunchWizard } from './LaunchWizard';
import { RouteBuilder } from './RouteBuilder';
import { RoutePage } from './RoutePage';
import { RouteActionModal } from './RouteActions';
import { RouteEdit } from './RouteEdit';

export type NetworkModalSpec = Extract<ModalSpec, { kind: 'route' | 'routeLaunch' | 'routeBuild' | 'rotationMove' | 'routeAction' | 'routeEdit' }>;

export default function NetworkModals({ m }: { m: NetworkModalSpec }) {
  switch (m.kind) {
    case 'route': return <RoutePage key={`${m.routeId}:${m.tab ?? ''}`} routeId={m.routeId} tab={m.tab} />;
    case 'routeLaunch': return <LaunchWizard key={`${m.routeId ?? ''}:${m.marketId ?? ''}`} routeId={m.routeId} marketId={m.marketId} />;
    case 'routeBuild': return <RouteBuilder key="build" from={m.from} to={m.to} />;
    case 'rotationMove': return <RotationMoveModal key={`${m.rotId}@${m.delta}`} rotId={m.rotId} delta={m.delta} back={m.back} />;
    case 'routeAction': return <RouteActionModal key={`${m.routeId}:${m.action}`} routeId={m.routeId} action={m.action} back={m.back} />;
    case 'routeEdit': return <RouteEdit key={`edit:${m.routeId}`} routeId={m.routeId} back={m.back} />;
  }
}

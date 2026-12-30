import type { RuntimeName, RuntimeTarget } from '../types';
import { getRepairTargets, needsRepair, retirableCopies, type TargetActivity, type TargetCheck } from '../sync/adapter-run';
import { sameSkillFilter } from '../sync/skill-filter';

export type DistributionState = 'unknown' | 'checking' | 'repairing' | 'clean' | 'drift' | 'blocked' | 'unavailable' | 'repair-failed';

export interface DistributionNode {
	id: string;
	label: string;
	path: string;
	state: DistributionState;
}

export interface DistributionInput {
	targets: RuntimeTarget[];
	checks: TargetCheck[];
	activity: TargetActivity | null;
	blocked: boolean;
	runtimeLabel?: (runtime: RuntimeName) => string;
}

/** The check that still describes this target. An old result must not follow a target to a different path, runtime or filter. */
export function matchingCheck(checks: TargetCheck[], target: TargetCheck['target']): TargetCheck | undefined {
	return checks.find((item) => item.target.id === target.id
		&& item.target.path === target.path
		&& item.target.runtime === target.runtime
		&& sameSkillFilter(item.target, target));
}

/** True while one-click repair would change a configured target, judged from the checks the board shows. */
export function repairNeeded(targets: RuntimeTarget[], checks: TargetCheck[]): boolean {
	return getRepairTargets(targets).some((target) => {
		const check = matchingCheck(checks, target);
		return check !== undefined && needsRepair(check);
	});
}

/** Read structured check results, never infer success from an aggregate log. */
export function distributionNodes(input: DistributionInput): DistributionNode[] {
	return getRepairTargets(input.targets).map((target) => {
		const check = matchingCheck(input.checks, target);
		let state: DistributionState = 'unknown';
		if (input.activity?.targetId === target.id) state = input.activity.phase;
		else if (check?.repairFailed) state = 'repair-failed';
		else if (check) {
			if (check.result.native?.kind === 'blocked') state = 'blocked';
			else if (!check.repairable || check.result.native?.kind === 'error' || check.result.exitCode === 2) state = 'unavailable';
			// A copy whose skill left the source is a difference the repair would remove.
			else state = check.result.status === 'passed' && retirableCopies(check) === 0 ? 'clean' : 'drift';
		} else if (input.blocked) state = 'unavailable';
		return { id: target.id, label: target.label.trim() || (input.runtimeLabel ? input.runtimeLabel(target.runtime) : target.runtime), path: target.path, state };
	});
}

export interface DeckPoint { x: number; y: number }

export const DECK_CENTER: DeckPoint = { x: 210, y: 104 };

/** The figure's view box. It starts 8 units above the plates so the top agent's label stays inside. */
export const DECK_VIEW_BOX = '0 -8 420 243';

/**
 * Where a node's label baseline sits relative to the node. Labels go on the outer side of the ring:
 * below a node in the upper half, a label would lie on that node's own route to the source, or on
 * the plate of the node beneath it.
 */
export function labelOffset(point: DeckPoint): number {
	return point.y < DECK_CENTER.y - 3 ? -22 : 35;
}

/** Geometry follows the configured target count; it is not a fixed six-agent illustration. */
export function deckPositions(count: number): DeckPoint[] {
	return Array.from({ length: count }, (_, index) => {
		const angle = count <= 2 ? index * Math.PI : -Math.PI / 2 + index * 2 * Math.PI / count;
		return { x: DECK_CENTER.x + Math.cos(angle) * 140, y: DECK_CENTER.y + Math.sin(angle) * 72 };
	});
}

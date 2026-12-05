import type { Strings } from '../i18n';
import type { TargetCheck } from '../sync/adapter-run';
import type { SkillDriftDiff } from '../sync/drift-diff';
import { planInstalls } from '../sync/install-plan';

function renderDriftDiff(container: HTMLElement, skillName: string, diff: SkillDriftDiff, strings: Strings): void {
	const counts = { added: diff.added.length, removed: diff.removed.length, modified: diff.modified.length };
	if (!counts.added && !counts.removed && !counts.modified) return;
	const details = container.createEl('details', { cls: 'skill-switchboard-details skill-switchboard-diff-details' });
	details.setAttribute('data-drift-diff', skillName);
	details.createEl('summary', { text: strings.driftDiffSummary(counts) });
	const body = details.createDiv('skill-switchboard-diff-body');
	const files = body.createDiv('skill-switchboard-diff-files');
	for (const filePath of diff.modified) {
		files.createDiv({ text: `~ ${filePath} (${strings.diffFileStatus('modified')})`, cls: 'skill-switchboard-diff-file is-modified' });
	}
	for (const filePath of diff.added) {
		files.createDiv({ text: `+ ${filePath} (${strings.diffFileStatus('added')})`, cls: 'skill-switchboard-diff-file is-added' });
	}
	for (const filePath of diff.removed) {
		files.createDiv({ text: `- ${filePath} (${strings.diffFileStatus('removed')})`, cls: 'skill-switchboard-diff-file is-removed' });
	}
	if (diff.skillMdDiff) {
		body.createDiv({ text: strings.diffSkillHeading, cls: 'skill-switchboard-diff-heading' });
		if (diff.skillMdDiff.omittedReason) {
			body.createDiv({ text: strings.diffOmitted(diff.skillMdDiff.omittedReason), cls: 'skill-switchboard-evidence-note' });
		} else if (diff.skillMdDiff.lines.length > 0) {
			const preview = body.createDiv('skill-switchboard-diff-preview');
			for (const line of diff.skillMdDiff.lines) {
				const prefix = line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  ';
				preview.createDiv({ text: `${prefix}${line.text}`, cls: `skill-switchboard-diff-line is-${line.kind}` });
			}
			if (diff.skillMdDiff.truncated) {
				body.createDiv({ text: strings.diffTruncated, cls: 'skill-switchboard-evidence-note' });
			}
		}
	}
}

/**
 * What a repair would do on one target. Problems open first; healthy copies
 * stay available without dominating the panel. Returns whether anything was drawn.
 */
export function renderTargetPlan(container: HTMLElement, check: TargetCheck, strings: Strings): boolean {
	const native = check.result.native;
	if (native?.kind === 'error' || !native?.installs?.length) return false;
	const plan = planInstalls(native.installs);
	const section = container.createDiv('skill-switchboard-install-plan');
	section.createEl('h4', { text: `${strings.installPlanTitle} · ${strings.installPlanCounts(plan.counts)}` });
	section.createDiv({ text: strings.installPlanDescription, cls: 'skill-switchboard-evidence-note' });
	for (const action of ['blocked', 'install', 'update', 'current'] as const) {
		const items = plan.groups[action];
		if (!items.length) continue;
		const group = section.createEl('details', { cls: 'skill-switchboard-details' });
		group.setAttribute('data-install-group', action);
		group.open = action === 'blocked';
		group.createEl('summary', { text: `${strings.installAction(action)} · ${items.length}` });
		for (const item of items) {
			const row = group.createDiv('skill-switchboard-plan-item');
			row.createEl('strong', { text: `${item.name} · ${strings.installState(item.state)}` });
			if (action === 'blocked') row.createDiv({ text: item.detail, cls: 'skill-switchboard-evidence-note' });
			if (item.path) row.createDiv({ text: item.path, cls: 'skill-switchboard-path' });
			if (action === 'update' && item.diff) renderDriftDiff(row, item.name, item.diff, strings);
		}
	}
	return true;
}

/**
 * Copies on one target whose source skill is gone.
 *
 * These are the only copies a repair removes, so they are shown apart from the
 * install plan: the plan is about what the source installs, this is about what
 * the source no longer installs but the ledger still owns. Returns whether
 * anything was drawn.
 */
export function renderTargetOrphans(container: HTMLElement, check: TargetCheck, strings: Strings): boolean {
	const sweepable = check.result.native?.orphanCandidates ?? [];
	const kept = (check.result.native?.orphanEntries ?? []).filter((entry) => entry.reason !== null);
	if (!sweepable.length && !kept.length) return false;
	const section = container.createDiv('skill-switchboard-install-plan');
	section.setAttribute('data-install-group', 'orphan');
	section.createEl('h4', { text: strings.orphanPlanTitle });
	section.createDiv({ text: strings.orphanPlanDescription, cls: 'skill-switchboard-evidence-note' });
	const body = section.createDiv('skill-switchboard-resource-details');
	for (const candidate of sweepable) {
		const item = body.createDiv('skill-switchboard-plan-item');
		item.createEl('strong', { text: `${candidate.skill} · ${strings.orphanRetire}` });
		if (candidate.target) item.createDiv({ text: candidate.target, cls: 'skill-switchboard-evidence-note' });
		if (candidate.path) item.createDiv({ text: candidate.path, cls: 'skill-switchboard-path' });
	}
	// A kept copy is listed with its reason, so it reads as "reported, not removed".
	for (const candidate of kept) {
		const item = body.createDiv('skill-switchboard-plan-item');
		const reason = candidate.reason ?? 'unknown-copy';
		item.createEl('strong', { text: `${candidate.skill} · ${strings.orphanKept} · ${strings.orphanReasonEdited(reason)}` });
		if (candidate.path) item.createDiv({ text: candidate.path, cls: 'skill-switchboard-path' });
	}
	return true;
}

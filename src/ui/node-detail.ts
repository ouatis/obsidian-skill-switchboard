import { setIcon } from 'obsidian';
import type { Strings } from '../i18n';
import type { SkillIndex } from '../scanner';
import type { RepairSummary, TargetCheck } from '../sync/adapter-run';
import type { ManifestCheckResult } from '../sync/manifest';
import type { AdapterCheckResult } from '../sync/result';
import type { DistributionNode } from './distribution-state';
import { renderTargetOrphans, renderTargetPlan } from './install-plan';
import { orphanTotals, repairTotals } from './repair-summary';

/** Everything the details read. The plugin satisfies it as it is. */
export interface DetailState {
	checksStale: boolean;
	targetCheckedAt: number;
	adapterCheck: AdapterCheckResult | null;
	adapterCheckRunning: boolean;
	targetChecks: TargetCheck[];
	manifestCheck: ManifestCheckResult | null;
	adapterRepair: AdapterCheckResult | null;
	adapterRepairRunning: boolean;
	lastRepairSummary: RepairSummary | null;
	index: SkillIndex;
}

type CopyOutput = (output: string) => Promise<void>;

/**
 * One agent: where its copies live, what a repair would change there, why it
 * cannot be repaired, and what the last repair did to it. Each fact the old
 * diagnostic panel listed for this target, and none about the others.
 */
export function renderTargetDetail(
	container: HTMLElement,
	node: DistributionNode,
	check: TargetCheck | undefined,
	state: DetailState,
	strings: Strings,
	onCopyOutput: CopyOutput,
): void {
	container.createDiv({ text: node.path, cls: 'skill-switchboard-path' });
	const idle = !state.adapterCheckRunning && !state.adapterRepairRunning;
	if (idle && state.checksStale) renderStatusRow(container, state.targetCheckedAt ? strings.checksStale : strings.checkNotYet, 'unknown', 'clock');
	else if (idle && !check) renderStatusRow(container, strings.checkNotYet, 'unknown', 'clock');
	if (check && !state.checksStale) {
		renderTargetPlan(container, check, strings);
		renderTargetOrphans(container, check, strings);
		const found = check.result.native?.unmanagedEntries ?? [];
		if (found.length) {
			const details = container.createEl('details', { cls: 'skill-switchboard-details' });
			details.createEl('summary', { text: `${strings.foundUnmanaged} · ${found.length}`, cls: 'skill-switchboard-check-label' });
			for (const entry of found) details.createDiv({ text: entry, cls: 'skill-switchboard-path' });
		}
		// A target that did not pass explains itself with its own check output.
		if (check.result.status !== 'passed' && check.result.output) {
			renderOutputBlock(container, strings, strings.adapterCheckOutput, check.result.output, onCopyOutput);
		}
	}
	const repaired = state.lastRepairSummary?.details.find((item) => item.targetId === node.id);
	if (repaired) {
		const changedSkills = repaired.repair.native?.changedSkills ?? [];
		const retiredSkills = repaired.repair.native?.retiredSkills ?? [];
		const touched = [...changedSkills, ...retiredSkills];
		const succeeded = repaired.repair.status === 'passed' && (!repaired.followUp || repaired.followUp.status === 'passed');
		const summaryLabel = touched.join(', ')
			|| (succeeded ? strings.adapterCheckPassed : strings.repairAllFailed(1));
		const details = container.createEl('details', { cls: 'skill-switchboard-details' });
		details.createEl('summary', { text: `${strings.repairChanges} · ${summaryLabel}`, cls: 'skill-switchboard-check-label' });
		const body = details.createDiv('skill-switchboard-resource-details');
		for (const change of repaired.repair.native?.changes ?? []) {
			body.createDiv({ text: `${strings.changeLabel(change.kind, change.action)} · ${change.path}`, cls: 'skill-switchboard-path' });
		}
		for (const retired of retiredSkills) {
			body.createDiv({ text: `${strings.orphanRetire} · ${retired}`, cls: 'skill-switchboard-path' });
		}
		if (repaired.repair.status !== 'passed' && repaired.repair.output) {
			renderOutputBlock(container, strings, strings.repairAllOutput, repaired.repair.output, onCopyOutput);
		}
	}
	container.createDiv({ text: strings.distributionDisclaimer, cls: 'skill-switchboard-evidence-note' });
}

/**
 * The canonical source: where it is, how many skills it holds, what could not
 * be read, the state of supporting resources, the last repair across all
 * agents, and when everything was last checked.
 */
export function renderSourceDetail(
	container: HTMLElement,
	sourcePath: string,
	state: DetailState,
	strings: Strings,
	onCopyOutput: CopyOutput,
): void {
	container.createDiv({ text: sourcePath, cls: 'skill-switchboard-path' });
	const facts = [strings.sourceSkillCount(state.index.skills.length)];
	if (state.targetCheckedAt) facts.push(`${strings.distributionLastCheck} ${clock(state.targetCheckedAt)}`);
	container.createDiv({ text: facts.join(' · '), cls: 'skill-switchboard-evidence-note' });

	const manifest = state.manifestCheck;
	const check = state.adapterCheck;
	if (manifest?.status === 'failed') {
		renderStatusRow(container, strings.sourceBlocked, 'failed', 'alert-triangle');
		if (manifest.output) renderOutputBlock(container, strings, strings.adapterCheckOutput, manifest.output, onCopyOutput);
	} else if (check?.status === 'failed' && state.targetChecks.length === 0 && !state.adapterCheckRunning) {
		// The run stopped before it reached any agent, so its reason belongs to the source.
		renderStatusRow(container, strings.adapterCheckFailed(check.exitCode), 'failed', 'alert-triangle');
		if (check.output) renderOutputBlock(container, strings, strings.adapterCheckOutput, check.output, onCopyOutput);
	}

	if (state.index.errors.length) {
		const warnings = container.createDiv('skill-switchboard-errors');
		warnings.createEl('strong', { text: `${strings.scanWarnings} · ${state.index.errors.length}` });
		for (const error of state.index.errors) warnings.createDiv({ text: error });
	}

	const resources = manifest?.resources;
	if (resources && !state.checksStale) {
		const text = resources.status === 'failed' ? strings.resourcesFailed : resources.status === 'warning' ? strings.resourcesWarning
			: resources.packages.length ? strings.resourcesComplete(resources.packages.length, resources.packages.reduce((count, item) => count + item.verifiedFiles, 0)) : strings.resourcesNone;
		renderStatusRow(container, `${strings.resourcesLabel} · ${text}`, resources.status === 'failed' ? 'failed' : resources.status === 'warning' ? 'warning' : 'passed', resources.status === 'passed' ? 'package-check' : 'package-search');
		if (resources.status === 'failed') container.createDiv({ text: strings.sourceResourcesBlocked, cls: 'skill-switchboard-evidence-note' });
		if (resources.packages.length) {
			const details = container.createEl('details', { cls: 'skill-switchboard-details' });
			details.createEl('summary', { text: strings.resourceDetails, cls: 'skill-switchboard-check-label' });
			const body = details.createDiv('skill-switchboard-resource-details');
			for (const item of resources.packages) {
				body.createEl('strong', { text: `${item.skill} · ${item.verifiedFiles}/${item.files}` });
				if (item.location === 'external') body.createDiv({ text: strings.externalPackageStorage, cls: 'skill-switchboard-evidence-note' });
				body.createDiv({ text: item.path, cls: 'skill-switchboard-path' });
				for (const issue of item.issues.slice(0, 30)) body.createDiv({ text: `${strings.resourceIssue(issue.code)} · ${issue.path}` });
				if (item.issues.length > 30) body.createDiv({ text: strings.moreLines(item.issues.length - 30) });
			}
		}
	}

	renderRepairResult(container, state, strings, onCopyOutput);

	const otherDevices = container.createEl('details', { cls: 'skill-switchboard-details' });
	otherDevices.createEl('summary', { text: `${strings.crossDeviceLabel} · ${strings.crossDeviceUnverified}`, cls: 'skill-switchboard-check-label' });
	otherDevices.createDiv({ text: strings.crossDeviceExplanation, cls: 'skill-switchboard-evidence-note' });
}

/** A repair runs from the source to every agent, so its overall result sits with the source. */
function renderRepairResult(container: HTMLElement, state: DetailState, strings: Strings, onCopyOutput: CopyOutput): void {
	const repair = state.adapterRepair;
	const running = state.adapterRepairRunning;
	if (!running && !repair) return;
	const passed = repair?.status === 'passed';
	const summary = state.lastRepairSummary;
	const totals = summary ? repairTotals(summary) : null;
	// Retired copies are not files, so they get their own clause instead of
	// inflating the written-file count.
	const retired = summary ? orphanTotals(summary) : null;
	const retiredText = retired && (retired.retired || retired.kept) ? ` · ${strings.orphanTotals(retired.retired, retired.kept)}` : '';
	const text = running
		? strings.repairAllRunning
		: passed
			? totals?.targets ? `${strings.repairSummary(totals.targets, totals.skills, totals.files)}${retiredText}` : `${strings.repairAllNoDrift}${retiredText}`
			: summary && !summary.aborted && totals ? strings.repairPartial(totals.files, summary.failedCount) : strings.adapterCheckFailed(repair?.exitCode ?? 1);
	renderStatusRow(container, running ? text : `${strings.lastRepairResult} · ${text}`, running ? 'running' : state.checksStale ? 'unknown' : passed ? 'passed' : 'failed', running || passed ? 'wrench' : 'alert-triangle');
	if (repair?.output && !passed) renderOutputBlock(container, strings, strings.repairAllOutput, repair.output, onCopyOutput);
}

function clock(time: number): string {
	return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function renderStatusRow(container: HTMLElement, text: string, state: 'passed' | 'failed' | 'running' | 'warning' | 'unknown', icon: string): void {
	const row = container.createDiv('skill-switchboard-status');
	row.addClass(`is-${state}`);
	const marker = row.createSpan('skill-switchboard-status-icon');
	setIcon(marker, icon);
	row.createSpan({ text });
}

function renderOutputBlock(
	container: HTMLElement,
	strings: Strings,
	label: string,
	output: string,
	onCopyOutput: CopyOutput,
): void {
	const details = container.createEl('details', { cls: 'skill-switchboard-details' });
	details.createEl('summary', { text: label, cls: 'skill-switchboard-check-label' });
	const body = details.createDiv('skill-switchboard-output-body');
	const copyButton = body.createEl('button', {
		text: strings.copyOutput,
		cls: 'skill-switchboard-copy-button',
	});
	copyButton.setAttribute('type', 'button');
	copyButton.setAttribute('aria-label', strings.copyOutput);
	copyButton.addEventListener('click', () => void onCopyOutput(output));
	body.createEl('pre', { text: output, cls: 'skill-switchboard-check-output' });
}

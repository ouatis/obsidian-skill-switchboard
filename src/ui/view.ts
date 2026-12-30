import { ItemView, Notice, Scope, WorkspaceLeaf, setIcon } from 'obsidian';
import type SkillSwitchboardPlugin from '../main';
import { getStrings, Strings } from '../i18n';
import { getRepairTargets } from '../sync/adapter-run';
import { copyTextToClipboard } from '../utils/clipboard';
import { DistributionBoard, type DistributionBoardModel } from './distribution-board';
import { distributionNodes, matchingCheck, repairNeeded, type DistributionNode } from './distribution-state';
import { renderSourceDetail, renderTargetDetail } from './node-detail';
import { openPluginSettings } from './open-settings';
import { renderSetupGuide } from './setup-guide';

export const VIEW_TYPE_SKILL_SWITCHBOARD = 'skill-switchboard-view';

/**
 * The page is the board: the canonical source, the agents around it, and the
 * details of whichever node was opened. Two controls sit above it.
 */
export class SkillSwitchboardView extends ItemView {
	plugin: SkillSwitchboardPlugin;
	private distributionBoard: DistributionBoard | null = null;
	private pageEl: HTMLElement | null = null;
	private toolbarSlot: HTMLElement | null = null;
	private setupSlot: HTMLElement | null = null;
	private boardSlot: HTMLElement | null = null;
	private emptySlot: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: SkillSwitchboardPlugin) {
		super(leaf);
		this.plugin = plugin;
		// Escape closes an open node's details while this view has focus, and is
		// passed on untouched when nothing is open.
		this.scope = new Scope(plugin.app.scope);
		this.scope.register([], 'Escape', () => !this.distributionBoard?.close());
	}

	getViewType(): string {
		return VIEW_TYPE_SKILL_SWITCHBOARD;
	}

	getDisplayText(): string {
		return getStrings(this.plugin.language).viewTitle;
	}

	getIcon(): string {
		return 'waypoints';
	}

	onOpen(): Promise<void> {
		this.renderIndex();
		return Promise.resolve();
	}

	onClose(): Promise<void> {
		this.distributionBoard?.destroy();
		this.distributionBoard = null;
		this.pageEl = null;
		this.toolbarSlot = null;
		this.setupSlot = null;
		this.boardSlot = null;
		this.emptySlot = null;
		this.contentEl.empty();
		return Promise.resolve();
	}

	private ensureLayout(): void {
		if (this.pageEl && this.pageEl.parentElement === this.contentEl) return;
		this.contentEl.empty();
		this.contentEl.addClass('skill-switchboard-view');
		const page = this.contentEl.createDiv('skill-switchboard-page');
		this.pageEl = page;
		this.toolbarSlot = page.createDiv();
		this.setupSlot = page.createDiv();
		this.boardSlot = page.createDiv();
		this.emptySlot = page.createDiv();
	}

	renderIndex(): void {
		const strings = getStrings(this.plugin.language);
		this.ensureLayout();
		const toolbarSlot = this.toolbarSlot!;
		const setupSlot = this.setupSlot!;
		const boardSlot = this.boardSlot!;
		const emptySlot = this.emptySlot!;

		toolbarSlot.empty();
		this.renderToolbar(toolbarSlot, strings);

		const settings = this.plugin.settings;
		const readyTargets = getRepairTargets(settings.targets).length;
		const selectedRoot = settings.roots.find((root) => root.id === settings.syncRootId)
			?? (!settings.syncRootId ? settings.roots.find((root) => root.enabled && root.path.trim()) : undefined);
		setupSlot.empty();
		// The guide only appears while something is missing.
		renderSetupGuide(
			setupSlot,
			strings,
			{
				sourceReady: Boolean(selectedRoot?.enabled && selectedRoot.path.trim()),
				targetsReady: readyTargets > 0,
				indexReady: this.plugin.index.scannedAt > 0,
			},
			() => this.openSettings(),
			() => void this.plugin.refreshIndex(true),
			() => void this.plugin.importLocalSkills(),
		);

		// Keep the board mounted in place so redraws preserve keyboard focus and scroll position.
		if (!this.distributionBoard) {
			this.distributionBoard = new DistributionBoard(boardSlot, this.distributionModel(), (container, node) => this.renderDetail(container, node));
		} else {
			if (this.distributionBoard.element.parentElement !== boardSlot) boardSlot.appendChild(this.distributionBoard.element);
			this.updateDistributionBoard();
		}

		emptySlot.empty();
		if (this.plugin.index.skills.length === 0) {
			const empty = emptySlot.createDiv('skill-switchboard-empty');
			empty.createEl('h3', { text: strings.noSkillsTitle });
			empty.createEl('p', { text: strings.noSkillsDescription });
			const importButton = empty.createEl('button', {
				text: strings.importLocalSkillsButton,
				cls: 'skill-switchboard-button',
			});
			importButton.setAttribute('type', 'button');
			importButton.addEventListener('click', () => void this.plugin.importLocalSkills());
		}
	}

	updateDistributionBoard(): void {
		this.distributionBoard?.update(this.distributionModel());
	}

	private distributionModel(): DistributionBoardModel {
		const plugin = this.plugin;
		const strings = getStrings(plugin.language);
		const blocked = plugin.manifestCheck?.status === 'failed'
			|| (plugin.adapterCheck?.status === 'failed' && plugin.targetChecks.length === 0);
		const sourcePath = this.sourcePath();
		const nodes = distributionNodes({
			targets: plugin.settings.targets,
			checks: plugin.targetChecks,
			activity: plugin.targetActivity,
			blocked,
			runtimeLabel: strings.runtimeLabel,
		});
		return {
			nodes,
			sourcePath,
			sourceUnavailable: blocked,
			sourceWarnings: plugin.index.errors.length,
			// Each fact an open panel shows moves this key, so the panel is redrawn
			// exactly when it would read differently, and not on every hover.
			revision: [
				plugin.language,
				sourcePath,
				blocked,
				plugin.index.scannedAt,
				plugin.index.errors.length,
				plugin.targetCheckedAt,
				plugin.checksStale,
				plugin.adapterCheckRunning,
				plugin.adapterRepairRunning,
				plugin.adapterCheck?.status ?? '',
				plugin.adapterRepair?.status ?? '',
				plugin.manifestCheck?.status ?? '',
				plugin.manifestCheck?.resources?.status ?? '',
				nodes.map((node) => `${node.id}:${node.state}:${node.label}:${node.path}`).join(),
			].join('|'),
			strings,
		};
	}

	/** The active sync provider's canonical path, not an unrelated indexing root. */
	private sourcePath(): string {
		const plugin = this.plugin;
		const snapshot = plugin.manifestCheck?.snapshot;
		if (snapshot) return snapshot.sharedPrefix.replace(/\/$/, '') || snapshot.sharedRoot;
		const root = plugin.settings.syncRootId
			? plugin.settings.roots.find((item) => item.id === plugin.settings.syncRootId)
			: plugin.settings.roots.find((item) => item.enabled && item.path.trim());
		return root?.path ?? '';
	}

	private renderDetail(container: HTMLElement, node: DistributionNode | null): void {
		const strings = getStrings(this.plugin.language);
		const copy = (output: string) => this.copyOutput(output);
		if (!node) {
			renderSourceDetail(container, this.sourcePath(), this.plugin, strings, copy);
			return;
		}
		const target = getRepairTargets(this.plugin.settings.targets).find((item) => item.id === node.id);
		renderTargetDetail(container, node, target ? matchingCheck(this.plugin.targetChecks, target) : undefined, this.plugin, strings, copy);
	}

	private openSettings(): void {
		if (!openPluginSettings(this.app, this.plugin.manifest.id)) {
			new Notice(getStrings(this.plugin.language).settingsNotice);
		}
	}

	/** Refresh reads the source again and checks every agent; repair still asks first. */
	private renderToolbar(parent: HTMLElement, strings: Strings): void {
		const bar = parent.createDiv('skill-switchboard-header');
		if (this.plugin.settings.autoDistribute) {
			const auto = bar.createDiv('skill-switchboard-auto');
			setIcon(auto.createSpan({ cls: 'skill-switchboard-auto-icon', attr: { 'aria-hidden': 'true' } }), 'zap');
			auto.createSpan({ text: strings.autoDistributeOn });
		}
		const actions = bar.createDiv('skill-switchboard-actions');
		const busy = this.plugin.adapterCheckRunning || this.plugin.adapterRepairRunning || this.plugin.restoreRunning || this.plugin.importRunning;

		// Repair all is the page's one loud button, so it only appears when it would change something.
		if (this.plugin.adapterRepairRunning || repairNeeded(this.plugin.settings.targets, this.plugin.targetChecks)) {
			const primary = actions.createDiv('skill-switchboard-main-actions');
			const repair = actionButton(primary, strings.repairAllAdapters, 'wrench', 'mod-cta');
			repair.setAttribute('title', strings.repairAllDescription);
			repair.disabled = busy;
			repair.addEventListener('click', () => void this.plugin.repairAllAdapters());
		}

		const utilities = actions.createDiv('skill-switchboard-utility-actions');
		const checkedAt = this.plugin.targetCheckedAt;
		const refresh = iconButton(utilities, checkedAt ? `${strings.refreshAndCheck} · ${strings.distributionLastCheck} ${new Date(checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : strings.refreshAndCheck, 'refresh-cw');
		refresh.disabled = busy;
		refresh.addEventListener('click', () => void this.plugin.checkAdapters());

		const settings = iconButton(utilities, strings.settings, 'settings');
		settings.addEventListener('click', () => this.openSettings());
	}

	private async copyOutput(output: string): Promise<void> {
		const strings = getStrings(this.plugin.language);
		if (!output.trim()) {
			new Notice(strings.noOutputToCopy);
			return;
		}
		const copied = await copyTextToClipboard(output);
		new Notice(copied ? strings.outputCopied : strings.copyFailed);
	}
}

function actionButton(parent: HTMLElement, label: string, icon: string, extraClass = ''): HTMLButtonElement {
	const button = parent.createEl('button', { cls: `skill-switchboard-button ${extraClass}`.trim(), attr: { type: 'button' } });
	setIcon(button.createSpan('skill-switchboard-button-icon'), icon);
	button.createSpan({ text: label });
	return button;
}

/** Obsidian shows the aria-label as the tooltip, so the label is the only text. */
function iconButton(parent: HTMLElement, label: string, icon: string): HTMLButtonElement {
	const button = parent.createEl('button', { cls: 'skill-switchboard-icon-button', attr: { type: 'button', 'aria-label': label } });
	setIcon(button, icon);
	return button;
}

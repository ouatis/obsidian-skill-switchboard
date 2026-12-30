import { randomUUID } from 'node:crypto';
import { addIcon, getLanguage, Notice, Plugin } from 'obsidian';
import path from 'node:path';
import {
	normalizeSettings,
	SkillSwitchboardSettings,
	SkillSwitchboardSettingTab,
} from './settings';
import { SkillIndex, scanConfiguredRoots } from './scanner';
import { SkillSwitchboardView, VIEW_TYPE_SKILL_SWITCHBOARD } from './ui/view';
import { notifyWithCopy } from './ui/notice';
import { checkState, runRecord, writePluginStatus } from './status';
import { getStrings, languageFor, type Language } from './i18n';
import { registerCommands } from './commands';
import { confirmDetectedTargets, confirmRepair } from './ui/confirm-modal';
import { chooseSkillsToImport } from './ui/import-modal';
import { importSkillPackages, scanImportableSkills, type ImportSourceFolder } from './sync/import-skills';
import { orphanConfirmCount, repairPlanDetails } from './ui/repair-plan';
import type { AdapterCheckResult } from './sync/result';
import { createSyncProvider, ManifestCheckResult, SyncProvider, type SyncManifestSnapshot } from './sync-provider';
import {
	AdapterRunContext,
	RepairTarget,
	TargetActivity,
	TargetCheck,
	checkAllTargets,
	desktopPathFailure,
	getRepairTargets,
	runRepairAll,
	type RepairSummary,
	type AdapterRun,
} from './sync/adapter-run';
import { CheckFreshness } from './sync/freshness';
import { resolveSyncSource, resolveSyncSourceForVault, settingsCheckKey, type ManifestLocation } from './sync/source';
import { getVaultChangeImpact, type ResolvedVaultSource } from './sync/vault-change-impact';
import { localPackageRegistryPath, readLocalPackagePaths, resolveLocalPackagePath, saveLocalPackagePath } from './sync/package-paths';
import { existingRealPath } from './sync/filesystem';
import { pathsOverlap, resolveConfiguredPath } from './utils/paths';
import { discoverRuntimeTargets, type DiscoveredRuntimeTarget } from './sync/target-discovery';
import { machineSettingsPath, readMachineSettings, restoredSettings, hasLegacyConnections, persistSettings } from './settings/storage';
import { AutomaticDistribution } from './sync/automatic-distribution';
import { resolveAutomaticScope } from './sync/automatic-scope';
import { latestTargetSnapshot, restoreTargetSnapshot } from './sync/target-snapshot';

/** Fallback wait when the setting holds an unusable value. */
const INDEX_DEBOUNCE_MS = 500;

/*
 * Phosphor "plugs-connected" — MIT, (c) 2015-present Phosphor
 *
 * Two plugs meeting on one cable: the switchboard's own act of wiring a
 * skill source into agent targets. Same inline-path pattern and Phosphor
 * line language as the rest of the ouatis family icons.
 */
const PLUGS_CONNECTED = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><path d="M237.66,18.34a8,8,0,0,0-11.32,0l-52.4,52.41-5.37-5.38a32.05,32.05,0,0,0-45.26,0L100,88.69l-6.34-6.35A8,8,0,0,0,82.34,93.66L88.69,100,65.37,123.31a32,32,0,0,0,0,45.26l5.38,5.37-52.41,52.4a8,8,0,0,0,11.32,11.32l52.4-52.41,5.37,5.38a32,32,0,0,0,45.26,0L156,167.31l6.34,6.35a8,8,0,0,0,11.32-11.32L167.31,156l23.32-23.31a32,32,0,0,0,0-45.26l-5.38-5.37,52.41-52.4A8,8,0,0,0,237.66,18.34Zm-116.29,161a16,16,0,0,1-22.62,0L76.69,157.25a16,16,0,0,1,0-22.62L100,111.31,144.69,156Zm57.94-57.94L156,144.69,111.31,100l23.32-23.31a16,16,0,0,1,22.62,0l22.06,22A16,16,0,0,1,179.31,121.37ZM88.57,35A8,8,0,0,1,103.43,29l8,20A8,8,0,0,1,96.57,55ZM24.57,93A8,8,0,0,1,35,88.57l20,8A8,8,0,0,1,49,111.43l-20-8A8,8,0,0,1,24.57,93ZM231.43,163a8,8,0,0,1-10.4,4.46l-20-8A8,8,0,1,1,207,144.57l20,8A8,8,0,0,1,231.43,163Zm-64,58.06A8,8,0,0,1,152.57,227l-8-20A8,8,0,0,1,159.43,201Z"/></svg>`;

export default class SkillSwitchboardPlugin extends Plugin {
	settings!: SkillSwitchboardSettings;
	get machineSettingsPath(): string | null {
		const vaultPath = this.getVaultBasePath();
		return vaultPath ? machineSettingsPath(vaultPath) : null;
	}
	index: SkillIndex = { skills: [], errors: [], scannedAt: 0 };
	/** Trailing debounce for vault changes; cleared on refresh and unload. */
	private scanTimer: number | null = null;
	adapterCheck: AdapterCheckResult | null = null;
	adapterCheckRunning = false;
	adapterRepair: AdapterCheckResult | null = null;
	adapterRepairRunning = false;
	restoreRunning = false;
	importRunning = false;
	manifestCheck: ManifestCheckResult | null = null;
	targetChecks: TargetCheck[] = [];
	targetActivity: TargetActivity | null = null;
	targetCheckedAt = 0;
	syncProvider: SyncProvider = createSyncProvider();
	lastRepairSummary: RepairSummary | null = null;
	private readonly freshness = new CheckFreshness();
	private autoDiscoveredSource: ResolvedVaultSource | null = null;
	private checkTimer: number | null = null;
	private rootRefreshTimer: number | null = null;
	private rootsRefreshPending = false;
	private disposed = false;
	private indexKey = '';
	private rootsKey = '';
	private indexRevision = 0;
	private configurationKey = '';
	private latestOutput = '';
	private consentRevision = 0;
	private settingsQueue: Promise<void> = Promise.resolve();
	private validatingAutomaticInSave = false;
	private settingsTab?: SkillSwitchboardSettingTab;
	private readonly automatic = new AutomaticDistribution({
		enabled: () => !this.disposed && Boolean(this.settings?.autoDistribute),
		consent: () => this.settings?.autoDistributeScope ?? '',
		busy: () => this.adapterCheckRunning || this.adapterRepairRunning || this.restoreRunning || this.importRunning,
		scope: () => resolveAutomaticScope(this.getVaultBasePath() ?? '', this.settings),
		inspect: () => this.syncProvider.inspectManifest(this.getVaultBasePath() ?? ''),
		requestCheck: () => this.scheduleBackgroundCheck(),
		revoke: async () => {
			this.settings.autoDistribute = false; this.settings.autoDistributeScope = '';
			if (!this.validatingAutomaticInSave) await this.saveSettings();
			if (this.disposed) return;
			this.renderViews();
			this.settingsTab?.refreshAutomaticState();
			new Notice(getStrings(this.language).autoDistributeRevoked);
		},
		repair: (snapshot, current) => this.executeRepair(snapshot, current),
		failure: (output) => { if (!this.disposed) notifyWithCopy(getStrings(this.language), getStrings(this.language).autoDistributeFailed, output); },
	});
	localPackagePaths: Record<string, string> = {};
	localPackagePathsError = '';
	get packageRegistryPath(): string { return localPackageRegistryPath(); }
	get checksStale(): boolean { return this.freshness.stale; }
	/** The interface follows Obsidian's language; the language saved by 0.9.x is no longer read. */
	get language(): Language { return languageFor(getLanguage()); }

	async onload(): Promise<void> {
		await this.loadSettings();
		if (this.disposed) return;
		await this.reloadLocalPackagePaths();
		if (this.disposed) return;
		this.syncProvider = createSyncProvider(async (vaultPath) => ({ ...await resolveSyncSourceForVault(vaultPath, this.settings), packageRegistryPath: this.packageRegistryPath }));
		const strings = getStrings(this.language);

		this.registerView(
			VIEW_TYPE_SKILL_SWITCHBOARD,
			(leaf) => new SkillSwitchboardView(leaf, this),
		);

		addIcon('ssb-plugs-connected', PLUGS_CONNECTED);
		this.addRibbonIcon('ssb-plugs-connected', strings.openSwitchboard, () => {
			void this.activateView();
		});

		registerCommands(this);

		this.settingsTab = new SkillSwitchboardSettingTab(this.app, this);
		this.addSettingTab(this.settingsTab);

		this.app.workspace.onLayoutReady(() => {
			if (this.disposed) return;
			void writePluginStatus(this, {
				currentCheck: checkState('stale', 'Plugin loaded; waiting for a fresh read-only check.'),
			});
			// Obsidian emits create events while loading the vault. Subscribe only
			// after that pass, then scan the complete file list once.
			this.registerVaultChangeEvents();
			void this.refreshIndex(false).then(() => {
				if (this.disposed) return;
				void writePluginStatus(this);
				this.scheduleBackgroundCheck();
			});
		});
		this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
			if (leaf?.view.getViewType() === VIEW_TYPE_SKILL_SWITCHBOARD) this.scheduleBackgroundCheck();
		}));
		this.registerInterval(window.setInterval(() => this.scheduleBackgroundCheck(), 5 * 60 * 1000));
	}

	onunload(): void {
		this.disposed = true;
		this.consentRevision++;
		this.automatic.cancel();
		this.freshness.invalidate();
		this.indexRevision++;
		if (this.checkTimer !== null) window.clearTimeout(this.checkTimer);
		this.clearQueuedScan();
		this.clearRootRefresh();
		if (this.adapterCheckRunning) {
			void writePluginStatus(this, {
				currentCheck: checkState('stale', 'Plugin unloaded before the read-only check finished.'),
			});
		}
	}

	private invalidateChecks(reason = 'Source, settings, or indexed skills changed; run a fresh read-only check.'): void {
		this.automatic.cancel();
		this.freshness.invalidate();
		this.latestOutput = '';
		this.adapterCheck = null;
		this.manifestCheck = null;
		this.targetChecks = [];
		this.targetActivity = null;
		void writePluginStatus(this, { currentCheck: checkState('stale', reason) });
		this.renderViews();
	}

	private scheduleBackgroundCheck(): void {
		// Checks only read files, so they always run; 0.10.0 has no switch to turn them off.
		if (!this.app.workspace.layoutReady || this.disposed || this.adapterCheckRunning || this.adapterRepairRunning || this.restoreRunning || this.importRunning) return;
		if (this.checkTimer !== null) window.clearTimeout(this.checkTimer);
		const delay = Number.isFinite(this.settings.scanDelayMs) ? Math.max(0, this.settings.scanDelayMs) : INDEX_DEBOUNCE_MS;
		this.checkTimer = window.setTimeout(() => {
			this.checkTimer = null;
			if (!this.disposed) void this.checkAdapters(false, true);
		}, delay);
	}

	private registerVaultChangeEvents(): void {
		// A vault event beats a fixed interval: the index only needs rebuilding
		// when a file inside a configured root actually changed.
		this.registerEvent(this.app.vault.on('create', (file) => this.onVaultChanged(file.path)));
		this.registerEvent(this.app.vault.on('modify', (file) => this.onVaultChanged(file.path)));
		this.registerEvent(this.app.vault.on('delete', (file) => this.onVaultChanged(file.path)));
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => this.onVaultChanged(file.path, oldPath)));
	}

	/**
	 * Re-scans when a changed file falls inside a configured vault root. The index
	 * is small, so the whole scan is repeated rather than patched in place.
	 */
	private onVaultChanged(...changedPaths: string[]): void {
		const impact = getVaultChangeImpact(changedPaths, this.settings, this.getVaultBasePath(), this.autoDiscoveredSource);
		if (impact.affectsChecks) { this.invalidateChecks(); this.scheduleBackgroundCheck(); }
		if (!impact.affectsIndex) return;
		if (!this.settings.autoScan) { this.clearQueuedScan(); return; }
		this.clearQueuedScan();
		// The `number` control keeps this a number, but data saved by an earlier
		// build used a text control, so the value is still coerced on read.
		const stored = Number(this.settings.scanDelayMs);
		const delay = Number.isFinite(stored) && stored >= 0 ? stored : INDEX_DEBOUNCE_MS;
		this.scanTimer = window.setTimeout(() => {
			this.scanTimer = null;
			if (this.disposed || !this.settings.autoScan) return;
			void this.refreshIndex(false);
		}, delay);
	}

	private clearQueuedScan(): void {
		if (this.scanTimer !== null) window.clearTimeout(this.scanTimer);
		this.scanTimer = null;
	}

	private clearRootRefresh(): void {
		if (this.rootRefreshTimer !== null) window.clearTimeout(this.rootRefreshTimer);
		this.rootRefreshTimer = null;
	}

	private scheduleRootRefresh(): void {
		if (this.disposed || !this.rootsRefreshPending) return;
		// The queued read-only check rescans first, so a separate refresh only waits out a running check or repair.
		if (!this.adapterCheckRunning && !this.adapterRepairRunning && !this.restoreRunning && !this.importRunning) {
			this.clearRootRefresh();
			return;
		}
		this.clearRootRefresh();
		const stored = Number(this.settings.scanDelayMs);
		const delay = Number.isFinite(stored) && stored >= 0 ? stored : INDEX_DEBOUNCE_MS;
		this.rootRefreshTimer = window.setTimeout(() => {
			this.rootRefreshTimer = null;
			if (this.disposed) return;
			if (this.adapterRepairRunning || this.restoreRunning || this.importRunning) { this.scheduleRootRefresh(); return; }
			void this.refreshIndex(false);
		}, delay);
	}

	private enqueueSettingsWork<T>(work: () => Promise<T>): Promise<T> {
		const run = this.settingsQueue.catch(() => undefined).then(work);
		this.settingsQueue = run.then(() => undefined, () => undefined);
		return run;
	}

	private async loadSettingsInternal(): Promise<void> {
		const file = this.machineSettingsPath;
		const local = file ? await readMachineSettings(file) : null;
		const saved: unknown = await this.loadData();
		const normalized = normalizeSettings(restoredSettings(saved, local));
		this.settings = normalized.settings;
		if (normalized.recovered && !this.disposed) new Notice(getStrings(this.language).settingsRecovered);
		if (file && hasLegacyConnections(saved)) await persistSettings(this.settings, file, (data) => this.saveData(data), saved);
		this.configurationKey = settingsCheckKey(this.settings);
		this.rootsKey = JSON.stringify(this.settings.roots);
	}

	async loadSettings(): Promise<void> {
		return this.enqueueSettingsWork(() => this.loadSettingsInternal());
	}

	async saveSettings(): Promise<void> {
		if (!this.settings.autoScan) this.clearQueuedScan();
		const rootsKey = JSON.stringify(this.settings.roots);
		if (rootsKey !== this.rootsKey) {
			this.rootsKey = rootsKey;
			this.rootsRefreshPending = true;
			this.indexRevision++;
		}
		const key = settingsCheckKey(this.settings);
		if (key !== this.configurationKey) { this.configurationKey = key; this.invalidateChecks(); }
		return this.enqueueSettingsWork(async () => {
			if (this.settings.autoDistribute) {
				this.validatingAutomaticInSave = true;
				try { await this.automatic.validate(); }
				finally { this.validatingAutomaticInSave = false; }
			}
			if (!this.machineSettingsPath) throw new Error('Machine settings require a local desktop vault.');
			await persistSettings(this.settings, this.machineSettingsPath, (data) => this.saveData(data));
			if (!this.disposed) {
				this.scheduleRootRefresh();
				this.scheduleBackgroundCheck();
			}
		});
	}

	/** One explicit grant on this machine; synced preferences can never enable it. */
	async setAutoDistributionEnabled(enabled: boolean): Promise<boolean> {
		const request = ++this.consentRevision;
		this.automatic.reset();
		this.settings.autoDistribute = false;
		this.settings.autoDistributeScope = '';
		const strings = getStrings(this.language);
		try {
			await this.saveSettings();
			if (this.disposed) return false;
			// The toolbar mark follows the grant at once, not at the next check.
			this.renderViews();
			if (!enabled) return false;
			const vault = this.getVaultBasePath();
			if (!vault) throw new Error('Automatic distribution requires a local desktop vault.');
			const scope = await resolveAutomaticScope(vault, this.settings, strings);
			const manifest = await this.syncProvider.inspectManifest(vault);
			if (request !== this.consentRevision || this.disposed) return false;
			if (!manifest.snapshot) throw new Error(manifest.output);
			const confirmed = await confirmRepair(this.app, strings, strings.autoDistributeConfirm, scope.details,
				{ title: strings.autoDistribute, confirm: strings.autoDistributeAllow });
			if (!confirmed || request !== this.consentRevision || this.disposed) return false;
			const rechecked = await resolveAutomaticScope(vault, this.settings, strings);
			if (request !== this.consentRevision || this.disposed) return false;
			if (this.adapterRepairRunning || rechecked.key !== scope.key) throw new Error(strings.autoDistributeRevoked);
			this.settings.autoDistribute = true;
			this.settings.autoDistributeScope = scope.key;
			try { await this.saveSettings(); }
			catch (error) { this.settings.autoDistribute = false; this.settings.autoDistributeScope = ''; throw error; }
			if (!this.disposed) this.renderViews();
			return this.settings.autoDistribute;
		} catch (error) {
			if (!this.disposed) notifyWithCopy(strings, strings.autoDistributeFailed, error instanceof Error ? error.message : String(error));
			return false;
		}
	}

	async reloadLocalPackagePaths(): Promise<void> {
		try { this.localPackagePaths = await readLocalPackagePaths(this.packageRegistryPath); this.localPackagePathsError = ''; }
		catch (error) { this.localPackagePaths = {}; this.localPackagePathsError = error instanceof Error ? error.message : String(error); }
	}

	/** Detect and register standard runtime folders only after an explicit confirmation. */
	async detectRuntimeTargets(): Promise<void> {
		if (this.disposed) return;
		const strings = getStrings(this.language);
		let discovered: DiscoveredRuntimeTarget[];
		try {
			discovered = await discoverRuntimeTargets();
		} catch (error) {
			if (!this.disposed) new Notice(`${strings.detectRuntimeTargetsFailed}: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		if (this.disposed) return;
		if (discovered.length === 0) {
			new Notice(strings.detectRuntimeTargetsEmpty);
			return;
		}

		const vaultPath = this.getVaultBasePath() ?? process.cwd();
		const normalizedPath = (value: string): string => {
			const resolved = path.resolve(resolveConfiguredPath(value, vaultPath));
			return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
		};
		const registeredPaths = new Set(this.settings.targets.flatMap((target) => {
			if (!target.path.trim()) return [];
			try { return [normalizedPath(target.path)]; } catch { return []; }
		}));
		const additions = discovered.filter((target) => !registeredPaths.has(normalizedPath(target.path)));
		if (additions.length === 0) {
			new Notice(strings.detectRuntimeTargetsAlreadyConfigured);
			return;
		}

		const details = additions.map((target) => `${target.label} · ${target.path}`).join('\n');
		if (!await confirmDetectedTargets(this.app, strings, details) || this.disposed) return;

		const currentPaths = new Set(this.settings.targets.flatMap((target) => {
			if (!target.path.trim()) return [];
			try { return [normalizedPath(target.path)]; } catch { return []; }
		}));
		const confirmedAdditions = additions.filter((target) => !currentPaths.has(normalizedPath(target.path)));
		if (confirmedAdditions.length === 0) {
			new Notice(strings.detectRuntimeTargetsAlreadyConfigured);
			return;
		}

		const idPrefix = randomUUID().slice(0, 8);
		this.settings.targets.push(...confirmedAdditions.map((target, index) => ({
			id: `detected-${idPrefix}-${index.toString(36)}`,
			label: target.label,
			path: target.path,
			runtime: target.runtime,
			mode: 'copy' as const,
			enabled: true,
		})));
		try {
			await this.saveSettings();
			if (this.disposed) return;
			this.settingsTab?.refreshAutomaticState();
			new Notice(strings.detectedTargetsAdded(confirmedAdditions.length));
		} catch (error) {
			this.settings.targets = this.settings.targets.filter((target) => !target.id.startsWith(`detected-${idPrefix}-`));
			if (!this.disposed) new Notice(`${strings.detectRuntimeTargetsFailed}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async importLocalSkills(): Promise<void> {
		if (this.disposed || this.importRunning || this.adapterRepairRunning || this.restoreRunning) return;
		const strings = getStrings(this.language);
		const vaultPath = this.getVaultBasePath();
		if (!vaultPath) {
			new Notice(desktopPathFailure().output);
			return;
		}
		this.importRunning = true;
		let importedCount = 0;
		try {
			let destination: ManifestLocation;
			try {
				destination = await resolveSyncSourceForVault(vaultPath, this.settings);
			} catch (error) {
				if (error instanceof Error && error.message.includes('No unambiguous skills folder was found')) {
					destination = resolveSyncSource(vaultPath, this.settings);
				} else {
					throw error;
				}
			}
			if (this.disposed) return;
			const discovered = await discoverRuntimeTargets().catch((): DiscoveredRuntimeTarget[] => []);
			if (this.disposed) return;
			const folders: ImportSourceFolder[] = [
				...this.settings.targets
					.filter((target) => target.enabled && target.path.trim())
					.map((target) => ({
						label: target.label.trim() || (target.runtime ? strings.runtimeLabel(target.runtime) : target.path),
						path: resolveConfiguredPath(target.path, vaultPath),
						runtime: target.runtime,
					})),
				...discovered.map((item) => ({
					label: item.label,
					path: resolveConfiguredPath(item.path, vaultPath),
					runtime: item.runtime,
				})),
			];
			const scan = await scanImportableSkills(vaultPath, destination.sharedRoot, folders, {
				manifestPath: destination.manifestPath,
			});
			if (this.disposed) return;
			if (scan.candidates.length === 0) {
				new Notice(strings.importSkillsEmpty);
				return;
			}
			if (!scan.candidates.some((item) => item.status === 'ready')) {
				new Notice(strings.importSkillsNoneReady(scan.candidates.length));
				return;
			}
			const chosen = await chooseSkillsToImport(this.app, strings, scan);
			if (!chosen || chosen.length === 0 || this.disposed) return;

			const result = await importSkillPackages(vaultPath, destination.sharedRoot, chosen, {
				confineToVault: destination.confineToVault,
			});
			importedCount = result.imported.length;
			if (this.disposed) return;
			if (result.imported.length > 0) {
				this.invalidateChecks();
				await this.refreshIndex(false);
			}
			if (!this.disposed) {
				new Notice(
					result.failed.length > 0
						? strings.importSkillsPartial(result.imported.length, result.failed.length)
						: strings.importSkillsDone(result.imported.length, result.skipped.length),
				);
			}
		} catch (error) {
			if (!this.disposed) new Notice(`${strings.importSkillsFailed}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.importRunning = false;
			if (importedCount > 0 && !this.disposed) this.scheduleBackgroundCheck();
		}
	}

	async saveExternalPackagePath(id: string, directory: string): Promise<void> {
		if (!this.index.skills.some((skill) => skill.frontmatter.package_id === id)) throw new Error('Package is not declared by an indexed skill.');
		const vaultPath = this.getVaultBasePath();
		if (directory.trim() && vaultPath) {
			let source: string;
			try { source = (await resolveSyncSourceForVault(vaultPath, this.settings)).sharedRoot; }
			catch { source = resolveSyncSource(vaultPath, this.settings).sharedRoot; }
			const [realVault, realDirectory] = await Promise.all([
				existingRealPath(vaultPath),
				existingRealPath(resolveLocalPackagePath(directory)),
			]);
			let realSource = source;
			try { realSource = await existingRealPath(source); }
			catch (error) {
				if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
			}
			if (pathsOverlap(realVault, realDirectory) || pathsOverlap(realSource, realDirectory)) {
				throw new Error('External tool packages must not overlap the vault or canonical source.');
			}
		}
		this.localPackagePaths = await saveLocalPackagePath(id, directory, this.packageRegistryPath);
		this.localPackagePathsError = '';
		this.invalidateChecks();
		this.scheduleBackgroundCheck();
	}

	async onExternalSettingsChange(): Promise<void> {
		return this.enqueueSettingsWork(async () => {
			if (this.disposed) return;
			const previous = this.configurationKey;
			const previousRoots = this.rootsKey;
			await this.loadSettingsInternal();
			if (this.disposed) return;
			if (previousRoots !== this.rootsKey) {
				this.rootsRefreshPending = true;
				this.indexRevision++;
			}
			if (!this.settings.autoScan) this.clearQueuedScan();
			if (previous !== this.configurationKey) this.invalidateChecks();
			this.scheduleRootRefresh();
			this.renderViews();
			this.settingsTab?.refreshAutomaticState();
			this.scheduleBackgroundCheck();
		});
	}

	async refreshIndex(showNotice: boolean): Promise<void> {
		// A foreground or check-triggered refresh satisfies any queued scan.
		this.clearQueuedScan();
		this.clearRootRefresh();
		this.rootsRefreshPending = false;
		const revision = ++this.indexRevision;
		const roots = this.settings.roots.map((root) => ({ ...root }));
		const vaultPath = this.getVaultBasePath();
		let discoveredSource: ResolvedVaultSource | null = null;
		if (vaultPath) {
			try {
				const source = await resolveSyncSourceForVault(vaultPath, this.settings);
				if (source.autoDiscovered) {
					const realVault = await existingRealPath(vaultPath);
					discoveredSource = { sharedRoot: source.sharedRoot, manifestPath: source.manifestPath, vaultPath: realVault };
					const selected = this.settings.roots.find((root) => root.id === this.settings.syncRootId)
						?? (!this.settings.syncRootId ? this.settings.roots.find((root) => root.enabled && root.path.trim()) : undefined);
					const indexedRoot = roots.find((root) => root.id === selected?.id);
					if (indexedRoot) indexedRoot.path = path.relative(realVault, source.sharedRoot).replaceAll(path.sep, '/');
				}
			} catch {
				// The source check reports discovery errors; keep the index refresh usable.
			}
		}
		const index = await scanConfiguredRoots(this.app, roots);
		if (this.disposed || revision !== this.indexRevision) return;
		this.autoDiscoveredSource = discoveredSource;
		this.index = index;
		const key = JSON.stringify(this.index.skills.map((skill) => [skill.id, skill.sha256]));
		if (this.indexKey && this.indexKey !== key) { this.invalidateChecks(); this.scheduleBackgroundCheck(); }
		this.indexKey = key;
		this.renderViews();
		if (showNotice) {
			new Notice(getStrings(this.language).skillIndexRefreshed(this.index.skills.length));
		}
	}

	private adapterContext(revision: number, current?: () => boolean, options: { sweepOrphans?: boolean; ledgerDirectory?: string } = {}): AdapterRunContext {
		return {
			provider: this.syncProvider,
			settings: { targets: this.settings.targets.map((target) => ({ ...target })) },
			isCurrent: () => !this.disposed && this.freshness.isCurrent(revision) && current?.() !== false,
			snapshotDirectory: this.snapshotStore(),
			ledgerDirectory: options.ledgerDirectory ?? this.snapshotStore(),
			// Deletion is not overwrite: only a repair the user confirmed may retire.
			sweepOrphans: options.sweepOrphans === true,
			onTargetActivity: (activity) => {
				if (this.disposed || !this.freshness.isCurrent(revision)) return;
				this.targetActivity = activity;
				this.updateDistributionViews();
			},
			onTargetCheck: (check) => {
				if (this.disposed || !this.freshness.isCurrent(revision)) return;
				this.targetChecks = [...this.targetChecks.filter((item) => item.target.id !== check.target.id), check];
				this.targetActivity = null;
				this.updateDistributionViews();
			},
		};
	}

	/** Before/after copies of displaced target trees live inside the plugin directory. */
	snapshotStore(): string {
		// manifest is always set in Obsidian; the fallback keeps fixture plugins usable.
		return path.join(this.getVaultBasePath() ?? '', this.manifest?.dir ?? '', 'snapshots');
	}

	async restoreLatestSnapshot(): Promise<void> {
		if (this.disposed || this.adapterCheckRunning || this.adapterRepairRunning || this.restoreRunning || this.importRunning) return;
		const strings = getStrings(this.language);
		const vaultPath = this.getVaultBasePath();
		if (!vaultPath) {
			new Notice(desktopPathFailure().output);
			return;
		}
		this.automatic.cancel();
		if (this.checkTimer !== null) { window.clearTimeout(this.checkTimer); this.checkTimer = null; }
		this.restoreRunning = true;
		let restored = false;
		try {
			const snapshot = await latestTargetSnapshot(this.snapshotStore());
			if (this.disposed) return;
			if (!snapshot) {
				new Notice(strings.restoreNone);
				return;
			}
			const { skill, target } = snapshot.manifest;
			const confirmed = await confirmRepair(this.app, strings, strings.restoreConfirmMessage(skill, target), undefined, {
				title: strings.restoreTitle,
				confirm: strings.restoreConfirm,
			});
			if (!confirmed || this.disposed) return;
			let sharedRoot: string | undefined;
			try {
				sharedRoot = (await resolveSyncSourceForVault(vaultPath, this.settings)).sharedRoot;
			} catch {
				try { sharedRoot = resolveSyncSource(vaultPath, this.settings).sharedRoot; } catch { /* restore can still proceed if source is temporarily unconfigured */ }
			}
			const allowedTargets = this.settings.targets
				.filter((item) => item.enabled && item.path.trim())
				.flatMap((item) => {
					try { return [resolveConfiguredPath(item.path, vaultPath)]; } catch { return []; }
				});
			const { files } = await restoreTargetSnapshot(snapshot.directory, {
				vaultPath,
				sharedRoot,
				allowedTargets,
			});
			restored = true;
			if (!this.disposed) new Notice(strings.restoreDone(skill, files));
		} catch (error) {
			if (!this.disposed) new Notice(strings.restoreFailed(error instanceof Error ? error.message : String(error)));
		} finally {
			this.restoreRunning = false;
			if (restored && !this.disposed) {
				this.invalidateChecks('A target snapshot was restored; run a fresh read-only check.');
				this.scheduleBackgroundCheck();
			}
		}
	}

	async checkAdapters(showNotice = true, allowAutomatic = false): Promise<void> {
		if (this.disposed || this.adapterCheckRunning || this.adapterRepairRunning || this.restoreRunning || this.importRunning) return;
		if (this.checkTimer !== null) { window.clearTimeout(this.checkTimer); this.checkTimer = null; }
		this.adapterCheckRunning = true;
		this.invalidateChecks('A new read-only check was requested; the previous result is no longer current.');
		this.renderViews();

		const strings = getStrings(this.language);
		const basePath = this.getVaultBasePath();
		let revision = this.freshness.capture();
		let automaticRun: AdapterRun | undefined;
		try {
			await this.refreshIndex(false);
			revision = this.freshness.capture();
			if (!this.disposed && this.freshness.isCurrent(revision)) {
				await writePluginStatus(this, { currentCheck: checkState('running') });
			}
			const run = basePath ? await checkAllTargets(this.adapterContext(revision), basePath, strings.noRepairTargets) : null;
			const result = run?.result ?? desktopPathFailure();
			if (!this.disposed && this.freshness.accept(revision)) {
				if (run) { this.manifestCheck = run.manifest; this.targetChecks = run.checks; }
				if (run && allowAutomatic) automaticRun = run;
				this.adapterCheck = result;
				this.latestOutput = result.output;
				this.targetCheckedAt = Date.now();
				if (showNotice) notifyWithCopy(strings, result.status === 'passed' ? strings.adapterCheckPassed : strings.adapterCheckFailed(result.exitCode), result.output);
				await writePluginStatus(this, {
					lastCheck: runRecord(result.status, result.exitCode, result.output),
					currentCheck: checkState(result.status),
				});
			}
		} catch (error) {
			if (!this.disposed && this.freshness.accept(revision)) {
				const output = error instanceof Error ? error.message : String(error);
				this.adapterCheck = { status: 'failed', exitCode: 1, output };
				this.latestOutput = output;
				this.targetCheckedAt = Date.now();
				await writePluginStatus(this, {
					lastCheck: runRecord('failed', 1, output),
					currentCheck: checkState('failed'),
				});
			}
		} finally {
			this.adapterCheckRunning = false;
			this.targetActivity = null;
			if (!this.disposed) { this.renderViews(); if (this.checksStale) this.scheduleBackgroundCheck(); }
			if (automaticRun && !this.disposed && !this.checksStale) this.automatic.consider(automaticRun);
		}
	}

	/** Do not copy a historical success as the current diagnosis. */
	latestCheckOutput(): string {
		if (this.checksStale) return getStrings(this.language).checksStale;
		return (this.latestOutput || this.adapterCheck?.output || this.adapterRepair?.output || '').trim();
	}

	getRepairTargets(): RepairTarget[] {
		return getRepairTargets(this.settings.targets);
	}

	async repairAllAdapters(): Promise<void> {
		if (this.disposed || this.adapterCheckRunning || this.adapterRepairRunning || this.restoreRunning || this.importRunning) return;
		this.automatic.cancel();
		const strings = getStrings(this.language);
		const vaultPath = this.getVaultBasePath();
		if (!vaultPath) {
			const result = desktopPathFailure();
			this.adapterCheck = result;
			this.adapterRepair = result;
			this.renderViews();
			return;
		}

		// Pause automatic checks while confirmation is open; never overlap a read run and repair.
		this.adapterRepairRunning = true;
		this.renderViews();
		let confirmed: boolean;
		let approvedSnapshot: SyncManifestSnapshot | undefined;
		let previewComplete = false;
		const previewRevision = this.freshness.capture();
		try {
			const preview = await checkAllTargets(this.adapterContext(previewRevision), vaultPath, strings.noRepairTargets);
			if (this.disposed || !this.freshness.isCurrent(previewRevision)) throw new Error(strings.checksStale);
			if (preview.manifest.status === 'failed') throw new Error(preview.result.output);
			approvedSnapshot = preview.manifest.snapshot ?? undefined;
			this.manifestCheck = preview.manifest;
			this.adapterCheck = preview.result;
			this.latestOutput = preview.result.output;
			this.targetChecks = preview.checks;
			this.targetCheckedAt = Date.now();
			this.freshness.accept(previewRevision);
			previewComplete = true;
			await writePluginStatus(this, { lastCheck: runRecord(preview.result.status, preview.result.exitCode, preview.result.output), currentCheck: checkState(preview.result.status) });
			if (this.disposed) { this.adapterRepairRunning = false; return; }
			// The confirmation says plainly how many copies will be removed, because a
			// repair now can: retirement is the one destructive thing it does.
			const sweepable = orphanConfirmCount(preview.checks);
			const confirmMessage = sweepable ? `${strings.repairConfirmMessage}\n\n${strings.orphanConfirm(sweepable)}` : strings.repairConfirmMessage;
			confirmed = await confirmRepair(this.app, strings, confirmMessage, repairPlanDetails(preview.checks, strings));
			if (this.disposed) { this.adapterRepairRunning = false; return; }
			if (confirmed && !this.freshness.isCurrent(previewRevision)) throw new Error(strings.checksStale);
		} catch (error) {
			if (this.disposed) {
				this.adapterRepairRunning = false;
				return;
			}
			if (!previewComplete) this.invalidateChecks('Repair stopped unexpectedly; run a fresh read-only check.');
			const output = error instanceof Error ? error.message : String(error);
			this.adapterRepair = { status: 'failed', exitCode: 1, output };
			this.latestOutput = output;
			this.adapterRepairRunning = false;
			await writePluginStatus(this, { lastRepair: runRecord('failed', 1, output) });
			if (this.disposed) return;
			this.renderViews();
			notifyWithCopy(strings, strings.repairAllFailed(1), output);
			if (this.checksStale) this.scheduleBackgroundCheck();
			return;
		}
		if (!confirmed || this.disposed) {
			this.adapterRepairRunning = false;
			if (!this.disposed) { this.renderViews(); if (this.checksStale) this.scheduleBackgroundCheck(); }
			return;
		}
		await this.executeRepair(approvedSnapshot);
	}

	private async executeRepair(approvedSnapshot?: SyncManifestSnapshot, automaticCurrent?: () => boolean): Promise<RepairSummary | null> {
		if (automaticCurrent && (this.adapterCheckRunning || this.adapterRepairRunning || this.restoreRunning || this.importRunning || !automaticCurrent())) return null;
		const strings = getStrings(this.language);
		const vaultPath = this.getVaultBasePath();
		if (!vaultPath || this.disposed) return null;
		if (this.checkTimer !== null) { window.clearTimeout(this.checkTimer); this.checkTimer = null; }

		this.adapterRepairRunning = true;
		this.adapterRepair = null;
		this.adapterCheck = null;
		this.manifestCheck = null;
		this.targetChecks = [];
		this.targetActivity = null;
		this.targetCheckedAt = 0;
		this.freshness.invalidate();
		const revision = this.freshness.capture();
		void writePluginStatus(this, {
			currentCheck: checkState('stale', 'Repair may change runtime files; run a separate read-only check afterward.'),
		});
		this.renderViews();

		let summary: RepairSummary;
		// Automatic distribution may overwrite what it was authorized to overwrite;
		// it was never authorized to delete, so its repairs never sweep.
		const sweepOrphans = !automaticCurrent;
		try { summary = await runRepairAll(this.adapterContext(revision, automaticCurrent, { sweepOrphans }), vaultPath, strings, approvedSnapshot); }
		catch (error) {
			const output = error instanceof Error ? error.message : String(error);
			this.targetActivity = null;
			this.adapterRepairRunning = false;
			if (!this.disposed && automaticCurrent?.() !== false && this.freshness.isCurrent(revision)) {
				this.adapterRepair = { status: 'failed', exitCode: 1, output };
				this.latestOutput = output;
				await writePluginStatus(this, {
					lastRepair: runRecord('failed', 1, output),
					currentCheck: checkState('stale', 'Repair stopped unexpectedly; run a fresh read-only check.'),
				});
				if (!automaticCurrent) notifyWithCopy(strings, strings.repairAllFailed(1), output);
			}
			if (!this.disposed) {
				this.renderViews();
				if (this.checksStale) this.scheduleBackgroundCheck();
			}
			if (automaticCurrent) throw error;
			return null;
		}
		if (this.disposed || automaticCurrent?.() === false || !this.freshness.accept(revision)) {
			if (automaticCurrent?.() === false) this.freshness.invalidate();
			this.targetActivity = null;
			this.adapterRepairRunning = false;
			if (!this.disposed) { this.renderViews(); this.scheduleBackgroundCheck(); }
			return automaticCurrent?.() === false ? null : summary;
		}
		this.lastRepairSummary = summary;
		this.manifestCheck = summary.manifest;
		this.adapterCheck = summary.checkResult;
		this.adapterRepair = summary.repair;
		this.latestOutput = summary.repair.output;
		this.targetActivity = null;
		this.targetCheckedAt = Date.now();

		// A manifest failure aborts before any repair attempt, so it is reported as-is.
		if (summary.aborted) {
			this.adapterRepairRunning = false;
			await writePluginStatus(this, {
				lastRepair: runRecord(summary.repair.status, summary.repair.exitCode, summary.repair.output),
				currentCheck: checkState('stale', 'Repair aborted before targets were checked; run a fresh read-only check.'),
			});
			this.freshness.invalidate();
			if (!this.disposed) {
				this.renderViews();
				if (!automaticCurrent) notifyWithCopy(strings, strings.adapterCheckFailed(summary.repair.exitCode), summary.repair.output);
				this.scheduleBackgroundCheck();
			}
			return summary;
		}

		this.adapterRepairRunning = false;
		this.renderViews();
		if (!automaticCurrent) notifyWithCopy(
			strings,
			summary.failedCount === 0
				? strings.repairAllPassed(summary.repairedCount)
				: strings.repairAllFailed(summary.failedCount),
			summary.repair.output,
		);
		await writePluginStatus(this, {
			lastRepair: runRecord(this.adapterRepair.status, this.adapterRepair.exitCode, this.adapterRepair.output),
		});
		return summary;
	}

	getVaultBasePath(): string | null {
		const adapter = this.app.vault?.adapter as { getBasePath?: () => string } | undefined;
		return adapter?.getBasePath?.() ?? null;
	}

	private renderViews(): void {
		this.app.workspace
			.getLeavesOfType(VIEW_TYPE_SKILL_SWITCHBOARD)
			.forEach((leaf) => {
				const view = leaf.view;
				if (view instanceof SkillSwitchboardView) view.renderIndex();
			});
	}

	private updateDistributionViews(): void {
		this.app.workspace.getLeavesOfType(VIEW_TYPE_SKILL_SWITCHBOARD).forEach((leaf) => {
			if (leaf.view instanceof SkillSwitchboardView) leaf.view.updateDistributionBoard();
		});
	}

	async activateView(): Promise<void> {
		// An open switchboard is revealed where the reader left it, main area or sidebar; a new one opens as a tab.
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_SKILL_SWITCHBOARD)[0];
		const leaf = existing ?? this.app.workspace.getLeaf('tab');
		if (!existing) await leaf.setViewState({ type: VIEW_TYPE_SKILL_SWITCHBOARD, active: true });
		await this.app.workspace.revealLeaf(leaf);
		this.scheduleBackgroundCheck();
	}
}

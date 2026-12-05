import { EN } from './locales/en';
import { ZH_CN } from './locales/zh-CN';
import type { InstallAction, InstallCounts } from './sync/install-plan';
import type { RuntimeName } from './types';

export type Language = 'en' | 'zh-CN';

export interface Strings {
	runtimeLabel: (runtime: RuntimeName) => string;
	completeCopy: string;
	installState: (state: string) => string;
	foundUnmanaged: string;
	installPlanTitle: string;
	installPlanDescription: string;
	installPlanNoWrites: string;
	installPlanCounts: (counts: InstallCounts) => string;
	installAction: (action: InstallAction) => string;
	driftDiffSummary: (counts: { added: number; removed: number; modified: number }) => string;
	diffFileStatus: (kind: 'added' | 'removed' | 'modified') => string;
	diffSkillHeading: string;
	diffTruncated: string;
	diffOmitted: (reason: 'too-large' | 'binary') => string;
	setupTitle: string;
	setupDescription: string;
	setupSource: string;
	setupSourceDone: string;
	setupTargets: string;
	setupTargetsDone: string;
	setupIndex: string;
	setupIndexDone: string;
	setupOpenSettings: string;
	setupRefresh: string;
	openSwitchboard: string;
	refreshSkillIndex: string;
	refreshAndCheck: string;
	skillIndexRefreshed: (count: number) => string;
	viewTitle: string;
	distributionSource: string;
	sourceBlocked: string;
	sourceSkillCount: (count: number) => string;
	sourceUnreadable: (count: number) => string;
	detailClose: string;
	distributionSubtitle: (count: number) => string;
	distributionDisclaimer: string;
	distributionLastCheck: string;
	distributionUnknown: string;
	distributionChecking: string;
	distributionRepairing: string;
	distributionClean: string;
	distributionDrift: string;
	distributionBlocked: string;
	distributionUnavailable: string;
	distributionRepairFailed: string;
	adapterCheckPassed: string;
	adapterCheckFailed: (code: number) => string;
	adapterCheckOutput: string;
	copyOutput: string;
	outputCopied: string;
	copyFailed: string;
	moreLines: (count: number) => string;
	noOutputToCopy: string;
	copyCheckOutput: string;
	restoreLastSnapshot: string;
	restoreNone: string;
	restoreTitle: string;
	restoreConfirm: string;
	restoreConfirmMessage: (skill: string, target: string) => string;
	restoreDone: (skill: string, files: number) => string;
	restoreFailed: (error: string) => string;
	repairAllAdapters: string;
	repairAllDescription: string;
	repairConfirmMessage: string;
	confirmRepair: string;
	cancelRepair: string;
	repairAllRunning: string;
	repairAllOutput: string;
	repairAllNoDrift: string;
	repairAllPassed: (count: number) => string;
	repairAllFailed: (count: number) => string;
	noRepairTargets: string;
	checksStale: string;
	checkNotYet: string;
	sourceResourcesBlocked: string;
	resourcesLabel: string;
	resourcesComplete: (packages: number, files: number) => string;
	resourcesWarning: string;
	resourcesFailed: string;
	resourcesNone: string;
	resourceDetails: string;
	resourceIssue: (code: string) => string;
	crossDeviceLabel: string;
	crossDeviceUnverified: string;
	crossDeviceExplanation: string;
	repairSummary: (targets: number, skills: number | null, files: number | null) => string;
	repairChanges: string;
	lastRepairResult: string;
	changeLabel: (kind: string, action: string) => string;
	/** Orphan copies this plugin installed and could safely retire. */
	orphanPlanTitle: string;
	orphanPlanDescription: string;
	orphanRetire: string;
	orphanKept: string;
	orphanReasonEdited: (reason: string) => string;
	/**
	 * One paragraph for the repair confirmation, naming what will be removed.
	 * Empty when this computer has no orphan to retire.
	 */
	orphanConfirm: (copies: number) => string;
	/** The retirement command's own notice when there is nothing to retire. */
	orphanRetireNone: string;
	/** Title and body of the retirement command's confirmation. */
	orphanRetireTitle: string;
	orphanRetireConfirm: (copies: number) => string;
	orphanRetireConfirmAction: string;
	/** Success and failure summaries for a retirement-only pass. */
	orphanRetireDone: (copies: number, kept: number) => string;
	orphanRetireFailed: (failed: number) => string;
	/** Reported when the install ledger is missing, so no copy can be named as ours. */
	orphanLedgerUnavailable: string;
	/** Command palette label for the retirement command. */
	retireOrphanCopies: string;
	/** How many copies were retired and kept back during the last repair. */
	orphanTotals: (retired: number, kept: number) => string;
	repairPartial: (files: number | null, failed: number) => string;
	autoDistribute: string;
	autoDistributeDescription: string;
	autoDistributeConfirm: string;
	autoDistributeAllow: string;
	autoDistributeRevoked: string;
	autoDistributeFailed: string;
	autoDistributeOn: string;
	syncSource: string;
	localConnectionsDescription: string;
	canonicalRoot: string;
	canonicalRootDescription: string;
	chooseSource: string;
	chooseAgent: string;
	syncManifest: string;
	syncManifestDescription: string;
	syncManifestAuto: string;
	externalPackages: string;
	externalPackagesDescription: string;
	externalPackagesEmpty: string;
	externalPackagePath: string;
	externalPackageStorage: string;
	saveLocalPath: string;
	localPathSaved: string;
	localPathSaveFailed: string;
	settings: string;
	settingsNotice: string;
	settingsRecovered: string;
	skills: string;
	roots: string;
	targets: string;
	scanWarnings: string;
	noSkillsTitle: string;
	noSkillsDescription: string;
	externalRoot: string;
	sha256: string;
	overview: string;
	overviewDescription: string;
	skillRoots: string;
	skillRootsDescription: string;
	unnamedRoot: string;
	label: string;
	path: string;
	vaultRelative: string;
	externalDesktopFolder: string;
	enabled: string;
	remove: string;
	addSkillRoot: string;
	newRoot: string;
	runtimeTargets: string;
	runtimeTargetsDescription: string;
	unnamedTarget: string;
	targetPath: string;
	copy: string;
	symlink: string;
	wrapper: string;
	addRuntimeTarget: string;
	detectRuntimeTargets: string;
	detectRuntimeTargetsDescription: string;
	detectRuntimeTargetsEmpty: string;
	detectRuntimeTargetsAlreadyConfigured: string;
	detectRuntimeTargetsFailed: string;
	detectedTargetsConfirmTitle: string;
	detectedTargetsConfirmMessage: string;
	addDetectedTargets: string;
	detectedTargetsAdded: (count: number) => string;
	newTarget: string;
	importLocalSkills: string;
	importLocalSkillsButton: string;
	importLocalSkillsDescription: string;
	importSkillsTitle: string;
	importSkillsConfirmMessage: (destination: string) => string;
	importSkillsManifestNote: string;
	importFileCount: (count: number) => string;
	importSkillsSkippedSummary: (count: number) => string;
	importSkipReason: (status: string, reason?: string) => string;
	importSkillsConfirm: (count: number) => string;
	importSkillsEmpty: string;
	importSkillsNoneReady: (skipped: number) => string;
	importSkillsDone: (imported: number, skipped: number) => string;
	importSkillsPartial: (imported: number, failed: number) => string;
	importSkillsFailed: string;
	targetFilterButton: string;
	targetFilterTitle: (target: string) => string;
	targetFilterDescription: string;
	targetFilterModeLabel: string;
	targetFilterModeAll: string;
	targetFilterModeInclude: string;
	targetFilterModeExclude: string;
	targetFilterExtraLabel: string;
	targetFilterExtraPlaceholder: string;
	targetFilterSave: string;
	targetFilterSummary: (included: number, excluded: number) => string;
}

export function getStrings(language: Language): Strings {
	return language === 'zh-CN' ? ZH_CN : EN;
}

/**
 * The plugin speaks Obsidian's interface language. Obsidian's Chinese interfaces are `zh` and
 * `zh-TW`; both get the Simplified Chinese strings, and every other language gets English.
 */
export function languageFor(code: string): Language {
	return /^zh(?:-|$)/i.test(code) ? 'zh-CN' : 'en';
}

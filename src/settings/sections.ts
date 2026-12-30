import { randomUUID } from 'node:crypto';
import { Notice, Setting } from 'obsidian';
import { editTargetSkillFilter } from '../ui/target-filter-modal';
import type SkillSwitchboardPlugin from '../main';
import type { Strings } from '../i18n';
import { targetSkillFilter } from '../sync/skill-filter';
import { RUNTIME_NAMES, type RuntimeTarget, type SkillRoot } from '../types';

function newId(prefix: string): string {
	return `${prefix}-${randomUUID().slice(0, 8)}`;
}

async function saveSettingsSafely(plugin: SkillSwitchboardPlugin, strings: Strings): Promise<boolean> {
	try {
		await plugin.saveSettings();
		return true;
	} catch (error) {
		new Notice(`${strings.settingsSaveFailed}: ${error instanceof Error ? error.message : String(error)}`);
		return false;
	}
}

export function renderRootsSection(
	plugin: SkillSwitchboardPlugin,
	containerEl: HTMLElement,
	strings: Strings,
	refreshTab: () => void,
): void {
	new Setting(containerEl).setName(strings.skillRoots).setHeading();
	containerEl.createEl('p', {
		text: strings.skillRootsDescription,
		cls: 'skill-switchboard-muted',
	});

	plugin.settings.roots.forEach((root) => {
		const rootId = root.id;
		const setting = new Setting(containerEl).setName(root.label || strings.unnamedRoot);
		setting.addText((text) =>
			text.setValue(root.label).setPlaceholder(strings.label).onChange(async (value) => {
				const current = plugin.settings.roots.find((candidate) => candidate.id === rootId);
				if (!current) return;
				current.label = value;
				setting.setName(value || strings.unnamedRoot);
				await saveSettingsSafely(plugin, strings);
			}),
		);
		setting.addDropdown((dropdown) =>
			dropdown
				.addOption('vault', strings.vaultRelative)
				.addOption('external', strings.externalDesktopFolder)
				.setValue(root.kind)
				.onChange(async (value) => {
					const current = plugin.settings.roots.find((candidate) => candidate.id === rootId);
					if (!current) return;
					current.kind = value as SkillRoot['kind'];
					await saveSettingsSafely(plugin, strings);
				}),
		);
		setting.addText((text) =>
			text.setValue(root.path).setPlaceholder(strings.path).onChange(async (value) => {
				const current = plugin.settings.roots.find((candidate) => candidate.id === rootId);
				if (!current) return;
				current.path = value;
				await saveSettingsSafely(plugin, strings);
			}),
		);
		setting.addToggle((toggle) =>
			toggle.setValue(root.enabled).setTooltip(strings.enabled).onChange(async (value) => {
				const current = plugin.settings.roots.find((candidate) => candidate.id === rootId);
				if (!current) return;
				current.enabled = value;
				await saveSettingsSafely(plugin, strings);
				refreshTab();
			}),
		);
		setting.addButton((button) =>
			button.setButtonText(strings.remove).onClick(async () => {
				plugin.settings.roots = plugin.settings.roots.filter((candidate) => candidate.id !== rootId);
				if (plugin.settings.syncRootId === rootId) plugin.settings.syncRootId = '';
				await saveSettingsSafely(plugin, strings);
				refreshTab();
			}),
		);
	});

	new Setting(containerEl).addButton((button) =>
		button.setButtonText(strings.addSkillRoot).setCta().onClick(async () => {
			plugin.settings.roots.push({
				id: newId('root'),
				label: strings.newRoot,
				path: '',
				kind: 'external',
				enabled: true,
			});
			await saveSettingsSafely(plugin, strings);
			refreshTab();
		}),
	);
}

export function renderSyncSourceSection(plugin: SkillSwitchboardPlugin, containerEl: HTMLElement, strings: Strings): void {
	new Setting(containerEl).setName(strings.syncSource).setHeading();
	containerEl.createEl('p', { text: strings.localConnectionsDescription, cls: 'skill-switchboard-muted' });
	if (plugin.machineSettingsPath) containerEl.createDiv({ text: plugin.machineSettingsPath, cls: 'skill-switchboard-path' });
	new Setting(containerEl).setName(strings.canonicalRoot).setDesc(strings.canonicalRootDescription)
		.addDropdown((dropdown) => {
			dropdown.addOption('', strings.chooseSource);
			const enabledRoots = plugin.settings.roots.filter((item) => item.enabled);
			for (const root of enabledRoots) dropdown.addOption(root.id, root.label || root.path);
			const selectedValue = enabledRoots.some((item) => item.id === plugin.settings.syncRootId)
				? plugin.settings.syncRootId
				: '';
			dropdown.setValue(selectedValue).onChange(async (value) => {
				plugin.settings.syncRootId = value;
				await saveSettingsSafely(plugin, strings);
			});
		});
	const manifestDetails = containerEl.createEl('details', { cls: 'skill-switchboard-details skill-switchboard-advanced' });
	if (plugin.settings.syncManifestPath.trim()) manifestDetails.setAttribute('open', '');
	manifestDetails.createEl('summary', { text: strings.syncManifest });
	new Setting(manifestDetails).setName(strings.syncManifest).setDesc(strings.syncManifestDescription)
		.addText((text) => text.setValue(plugin.settings.syncManifestPath).setPlaceholder(strings.syncManifestAuto)
			.onChange(async (value) => { plugin.settings.syncManifestPath = value; await saveSettingsSafely(plugin, strings); }));
	new Setting(containerEl)
		.setName(strings.importLocalSkills)
		.setDesc(strings.importLocalSkillsDescription)
		.addButton((button) => button.setButtonText(strings.importLocalSkillsButton).onClick(async () => {
			button.setDisabled(true);
			try {
				await plugin.importLocalSkills();
			} finally {
				button.setDisabled(false);
			}
		}));
}

export function renderExternalPackagesSection(plugin: SkillSwitchboardPlugin, containerEl: HTMLElement, strings: Strings): void {
	const host = containerEl.createDiv();
	void plugin.reloadLocalPackagePaths().then(() => {
		if (!host.isConnected) return;
		const ids = [...new Set(plugin.index.skills.map((skill) => skill.frontmatter.package_id).filter((id): id is string => Boolean(id)))];
		// Stay out of the way when no indexed skill declares an external package.
		if (!ids.length && !plugin.localPackagePathsError && Object.keys(plugin.localPackagePaths).length === 0) return;
		new Setting(host).setName(strings.externalPackages).setHeading();
		host.createEl('p', { text: strings.externalPackagesDescription, cls: 'skill-switchboard-muted' });
		host.createDiv({ text: plugin.packageRegistryPath, cls: 'skill-switchboard-path' });
		if (plugin.localPackagePathsError) host.createDiv({ text: plugin.localPackagePathsError, cls: 'skill-switchboard-muted' });
		if (!ids.length) host.createDiv({ text: strings.externalPackagesEmpty, cls: 'skill-switchboard-muted' });
		for (const id of ids) {
			let directory = plugin.localPackagePaths[id] ?? '';
			new Setting(host).setName(id).setDesc(strings.externalPackagePath)
				.addText((text) => text.setValue(directory).setPlaceholder('~/tools/toolkit').onChange((value) => { directory = value; }))
				.addButton((button) => button.setButtonText(strings.saveLocalPath).onClick(async () => {
					button.setDisabled(true);
					try { await plugin.saveExternalPackagePath(id, directory); new Notice(strings.localPathSaved); }
					catch (error) { new Notice(`${strings.localPathSaveFailed}: ${error instanceof Error ? error.message : String(error)}`); }
					finally { button.setDisabled(false); }
				}));
		}
	});
}

export function renderTargetsSection(
	plugin: SkillSwitchboardPlugin,
	containerEl: HTMLElement,
	strings: Strings,
	refreshTab: () => void,
): void {
	new Setting(containerEl).setName(strings.runtimeTargets).setHeading();
	containerEl.createEl('p', {
		text: strings.runtimeTargetsDescription,
		cls: 'skill-switchboard-muted',
	});

	plugin.settings.targets.forEach((target) => {
		const targetId = target.id;
		const setting = new Setting(containerEl).setName(target.label || strings.unnamedTarget);
		setting.addText((text) =>
			text.setValue(target.label).setPlaceholder(strings.label).onChange(async (value) => {
				const current = plugin.settings.targets.find((candidate) => candidate.id === targetId);
				if (!current) return;
				current.label = value;
				setting.setName(value || strings.unnamedTarget);
				await saveSettingsSafely(plugin, strings);
			}),
		);
		setting.addText((text) =>
			text.setValue(target.path).setPlaceholder(strings.targetPath).onChange(async (value) => {
				const current = plugin.settings.targets.find((candidate) => candidate.id === targetId);
				if (!current) return;
				current.path = value;
				await saveSettingsSafely(plugin, strings);
			}),
		);
		const filter = targetSkillFilter(target);
		setting.setDesc(filter
			? `${strings.completeCopy} · ${strings.targetFilterSummary(filter.includeSkills?.length ?? 0, filter.excludeSkills?.length ?? 0)}`
			: strings.completeCopy);
		setting.addDropdown((dropdown) => {
			dropdown.addOption('', strings.chooseAgent);
			for (const runtime of RUNTIME_NAMES) dropdown.addOption(runtime, strings.runtimeLabel(runtime));
			dropdown.setValue(target.runtime ?? '').onChange(async (value) => {
				const current = plugin.settings.targets.find((candidate) => candidate.id === targetId);
				if (!current) return;
				current.runtime = value ? value as RuntimeTarget['runtime'] : undefined;
				await saveSettingsSafely(plugin, strings);
			});
		});
		setting.addToggle((toggle) =>
			toggle.setValue(target.enabled).setTooltip(strings.enabled).onChange(async (value) => {
				const current = plugin.settings.targets.find((candidate) => candidate.id === targetId);
				if (!current) return;
				current.enabled = value;
				await saveSettingsSafely(plugin, strings);
			}),
		);
		setting.addButton((button) =>
			button.setButtonText(strings.targetFilterButton).onClick(async () => {
				const liveBefore = plugin.settings.targets.find((candidate) => candidate.id === targetId);
				if (!liveBefore) return;
				const indexedNames = [...new Set(plugin.index.skills.map((skill) => skill.name))];
				const result = await editTargetSkillFilter(plugin.app, strings, liveBefore, indexedNames);
				if (!result) return;
				const current = plugin.settings.targets.find((candidate) => candidate.id === targetId);
				if (!current) return;
				if (result.includeSkills?.length) current.includeSkills = result.includeSkills;
				else delete current.includeSkills;
				if (result.excludeSkills?.length) current.excludeSkills = result.excludeSkills;
				else delete current.excludeSkills;
				await saveSettingsSafely(plugin, strings);
				refreshTab();
			}),
		);
		setting.addButton((button) =>
			button.setButtonText(strings.remove).onClick(async () => {
				plugin.settings.targets = plugin.settings.targets.filter((candidate) => candidate.id !== targetId);
				await saveSettingsSafely(plugin, strings);
				refreshTab();
			}),
		);
	});

	new Setting(containerEl)
		.setDesc(strings.detectRuntimeTargetsDescription)
		.addButton((button) => button.setButtonText(strings.detectRuntimeTargets).onClick(async () => {
			button.setDisabled(true);
			try {
				await plugin.detectRuntimeTargets();
			} finally {
				button.setDisabled(false);
			}
		}));

	new Setting(containerEl).addButton((button) =>
		button.setButtonText(strings.addRuntimeTarget).onClick(async () => {
			plugin.settings.targets.push({
				id: newId('target'),
				label: strings.newTarget,
				path: '',
				mode: 'copy',
				enabled: true,
			});
			await saveSettingsSafely(plugin, strings);
			refreshTab();
		}),
	);
}

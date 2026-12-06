import { Notice } from 'obsidian';
import { getStrings } from './i18n';
import type SkillSwitchboardPlugin from './main';
import { copyTextToClipboard } from './utils/clipboard';
import { restoreLatestSnapshot } from './ui/snapshots';

export function registerCommands(plugin: SkillSwitchboardPlugin): void {
	const strings = getStrings(plugin.language);

	plugin.addCommand({
		id: 'open-switchboard',
		name: strings.openSwitchboard,
		callback: () => void plugin.activateView(),
	});

	// The same action as the toolbar's button. The id is older than the name
	// and stays, so a hotkey bound to it keeps working.
	plugin.addCommand({
		id: 'refresh-skill-index',
		name: strings.refreshAndCheck,
		callback: () => void plugin.checkAdapters(),
	});

	plugin.addCommand({
		id: 'copy-adapter-check-output',
		name: strings.copyCheckOutput,
		callback: () => void copyLatestCheckOutput(plugin),
	});

	plugin.addCommand({
		id: 'restore-last-snapshot',
		name: strings.restoreLastSnapshot,
		callback: () => void restoreLatestSnapshot(plugin),
	});

	plugin.addCommand({
		id: 'import-local-skills',
		name: strings.importLocalSkills,
		callback: () => void plugin.importLocalSkills(),
	});
}

async function copyLatestCheckOutput(plugin: SkillSwitchboardPlugin): Promise<void> {
	const strings = getStrings(plugin.language);
	const output = plugin.latestCheckOutput();
	if (!output) {
		new Notice(strings.noOutputToCopy);
		return;
	}
	const copied = await copyTextToClipboard(output);
	new Notice(copied ? strings.outputCopied : strings.copyFailed);
}


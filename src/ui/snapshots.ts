import type SkillSwitchboardPlugin from '../main';

/**
 * Restores the newest snapshot in the store; the snapshot records its own
 * target. Run from the command palette; the repair confirmation names the command.
 */
export async function restoreLatestSnapshot(plugin: SkillSwitchboardPlugin): Promise<void> {
	await plugin.restoreLatestSnapshot();
}

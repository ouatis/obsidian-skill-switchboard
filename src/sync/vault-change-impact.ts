import path from 'node:path';
import { normalizeVaultPath } from '../utils/vault-paths';
import { resolveSyncSource, type SyncSourceSettings } from './source';

export interface VaultChangeImpact {
	/** A file changed inside an enabled vault-based skill root. */
	affectsIndex: boolean;
	/** The index or selected manifest changed, so adapter results are stale. */
	affectsChecks: boolean;
}

export interface ResolvedVaultSource {
	sharedRoot: string;
	manifestPath: string;
	/** Real path of the vault used to derive sharedRoot/manifestPath, when vaultPath may be a symlink. */
	vaultPath?: string;
}

function normalizeFsPath(value: string): string {
	const resolved = path.resolve(value);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sameFsPath(left: string, right: string): boolean {
	return normalizeFsPath(left) === normalizeFsPath(right);
}

function insideFsDir(directory: string, candidate: string): boolean {
	const dir = normalizeFsPath(directory);
	const target = normalizeFsPath(candidate);
	return target === dir || target.startsWith(`${dir}${path.sep}`);
}

/**
 * Decide which cached plugin state a set of vault-relative file changes affects.
 * Invalid source settings leave manifest matching unavailable; the next check
 * reports that configuration error, while configured skill-root changes still
 * invalidate existing results.
 */
export function getVaultChangeImpact(
	changedPaths: string[],
	settings: SyncSourceSettings,
	vaultPath: string | null,
	resolvedSource?: ResolvedVaultSource | null,
): VaultChangeImpact {
	const normalizedChanged = changedPaths.map((item) => normalizeVaultPath(item)).filter(Boolean);
	const normalizedRoots = settings.roots
		.filter((root) => root.enabled && root.kind === 'vault' && root.path.trim())
		.map((root) => normalizeVaultPath(root.path));
	let affectsIndex = normalizedChanged.some((changedPath) =>
		normalizedRoots.some((root) => root === '' || changedPath === root || changedPath.startsWith(`${root}/`)),
	);
	let affectsChecks = affectsIndex;
	const resolvedBase = resolvedSource?.vaultPath ?? vaultPath;
	try {
		if (vaultPath) {
			const source = resolveSyncSource(vaultPath, settings);
			affectsChecks ||= normalizedChanged.some((changedPath) => sameFsPath(path.resolve(vaultPath, changedPath), source.manifestPath));
			if (resolvedSource && resolvedBase) {
				affectsChecks ||= normalizedChanged.some((changedPath) => sameFsPath(path.resolve(resolvedBase, changedPath), resolvedSource.manifestPath));
			}
		}
	} catch {
		// Invalid source configuration is reported by the next check.
	}
	if (resolvedBase && resolvedSource) {
		const affectsResolvedSource = normalizedChanged.some((changedPath) =>
			insideFsDir(resolvedSource.sharedRoot, path.resolve(resolvedBase, changedPath)),
		);
		affectsIndex ||= affectsResolvedSource;
		affectsChecks ||= affectsResolvedSource;
	}
	return { affectsIndex, affectsChecks };
}

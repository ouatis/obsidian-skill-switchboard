import path from 'node:path';

/** Normalize a vault-relative path to Obsidian's forward-slash form ('' for vault root). */
export function normalizeVaultPath(value: string): string {
	const trimmed = value.trim().replace(/\\/g, '/');
	if (!trimmed) return '';
	const normalized = path.posix.normalize(trimmed).replace(/^\/+/, '').replace(/\/+$/, '');
	return normalized === '.' ? '' : normalized;
}

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RuntimeName } from '../types';
import { isInside, pathsOverlap } from '../utils/paths';
import { scalarFrontmatter } from '../utils/frontmatter';
import { existingRealPath } from './filesystem';
import { exists } from './install-state';
import { readPackageTree, type PackageFile } from './package-files';

export interface ImportSourceFolder {
	label: string;
	path: string;
	runtime?: RuntimeName;
}

export type ImportCandidateStatus = 'ready' | 'conflict' | 'duplicate' | 'invalid';

export interface ImportCandidate {
	name: string;
	sourceLabel: string;
	sourceFolder: string;
	sourceDir: string;
	fileCount: number;
	status: ImportCandidateStatus;
	reason?: string;
}

export interface ImportScanResult {
	destinationRoot: string;
	hasManifest: boolean;
	candidates: ImportCandidate[];
}

export interface ImportExecutionResult {
	destinationRoot: string;
	imported: string[];
	skipped: { name: string; reason: string }[];
	failed: { name: string; error: string }[];
}

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const WINDOWS_INVALID_CHARS = /[<>:"/\\|?*]/;
const MANIFEST_SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function invalidSegmentReason(segment: string): string | null {
	if (!segment || segment === '.' || segment === '..') return 'Invalid path segment.';
	if (WINDOWS_INVALID_CHARS.test(segment) || [...segment].some((character) => character.charCodeAt(0) < 32)) {
		return 'Contains unsupported filename characters.';
	}
	if (/[. ]$/.test(segment) || WINDOWS_RESERVED.test(segment)) {
		return 'Uses a non-portable filename.';
	}
	return null;
}

function validatePortableName(name: string): string | null {
	if (!name || name.length > 128 || name.startsWith('.')) return 'Invalid skill directory name.';
	return invalidSegmentReason(name);
}

function validateCanonicalSkillName(name: string): string | null {
	const portableError = validatePortableName(name);
	if (portableError) return portableError;
	if (name.length > 64 || !MANIFEST_SKILL_NAME.test(name)) {
		return 'Skill name must be lowercase letters, numbers, and hyphens (max 64 characters).';
	}
	return null;
}

function validateRelativePaths(files: readonly PackageFile[], skillName: string): string | null {
	const skillEntry = files.find((file) => file.path === 'SKILL.md');
	if (!skillEntry) return 'Missing SKILL.md entry file.';
	const metadata = scalarFrontmatter(skillEntry.bytes.toString('utf8'));
	if (metadata.name !== skillName || !metadata.description?.trim() || metadata.description.length > 1024) {
		return `SKILL.md frontmatter must declare name: ${skillName} and a non-empty description (max 1024 characters).`;
	}
	const seenFiles = new Set<string>();
	const seenDirs = new Map<string, string>();
	for (const file of files) {
		if (file.path.startsWith('/') || file.path.includes('\\')) return `Non-portable skill file: ${file.path}`;
		const parts = file.path.split('/');
		for (const part of parts) {
			if (invalidSegmentReason(part)) return `Non-portable skill file: ${file.path}`;
		}
		const folded = file.path.toLowerCase();
		if (seenFiles.has(folded) || seenDirs.has(folded)) return `Duplicate skill file: ${file.path}`;
		seenFiles.add(folded);
		let prefix = '';
		for (let index = 0; index < parts.length - 1; index++) {
			prefix = prefix ? `${prefix}/${parts[index]!}` : parts[index]!;
			const foldedPrefix = prefix.toLowerCase();
			if (seenFiles.has(foldedPrefix)) return `Duplicate skill file: ${file.path}`;
			const prior = seenDirs.get(foldedPrefix);
			if (prior && prior !== prefix) return `Case-colliding directory in skill package: ${prefix}`;
			seenDirs.set(foldedPrefix, prefix);
		}
	}
	return null;
}

async function readExistingEntryNames(directory: string): Promise<Set<string>> {
	const existing = new Set<string>();
	const visited = new Set<string>();

	async function scan(current: string, isRoot: boolean): Promise<void> {
		const realCurrent = await fs.realpath(current).catch(() => null);
		if (!realCurrent || visited.has(realCurrent)) return;
		visited.add(realCurrent);
		let entries;
		try {
			entries = await fs.readdir(current, { withFileTypes: true });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === 'ENOENT' || code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR') return;
			throw error;
		}
		for (const entry of entries) {
			if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
			if (isRoot) {
				if (entry.isDirectory() || entry.isSymbolicLink()) {
					existing.add(entry.name.toLowerCase());
				} else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
					existing.add(entry.name.slice(0, -3).toLowerCase());
				}
			}
			if (entry.isDirectory() && !entry.isSymbolicLink()) {
				const sub = path.join(current, entry.name);
				const skillFile = path.join(sub, 'SKILL.md');
				if (await exists(skillFile).catch(() => false)) {
					existing.add(entry.name.toLowerCase());
					try {
						const metadata = scalarFrontmatter(await fs.readFile(skillFile, 'utf8'));
						if (metadata.name) existing.add(metadata.name.toLowerCase());
					} catch {
						// Ignore unreadable SKILL.md here; directory name was already recorded.
					}
				} else {
					await scan(sub, false);
				}
			}
		}
	}

	await scan(directory, true);
	return existing;
}

async function safeReaddir(directory: string) {
	try {
		return await fs.readdir(directory, { withFileTypes: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') return [];
		throw error;
	}
}

async function discoverSkillDirectories(folderDir: string, runtime?: RuntimeName): Promise<{ name: string; dir: string }[]> {
	const entries = await safeReaddir(folderDir);
	const found: { name: string; dir: string }[] = [];
	for (const entry of entries) {
		if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue;
		const sub = path.join(folderDir, entry.name);
		if (await exists(path.join(sub, 'SKILL.md')).catch(() => false)) {
			found.push({ name: entry.name, dir: sub });
			continue;
		}
		if (runtime === 'hermes') {
			const nestedEntries = await safeReaddir(sub);
			for (const nested of nestedEntries) {
				if (nested.name.startsWith('.') || nested.isSymbolicLink() || !nested.isDirectory()) continue;
				const nestedDir = path.join(sub, nested.name);
				if (await exists(path.join(nestedDir, 'SKILL.md')).catch(() => false)) {
					found.push({ name: nested.name, dir: nestedDir });
				}
			}
		}
	}
	return found.sort((left, right) => left.name.localeCompare(right.name, 'en') || left.dir.localeCompare(right.dir, 'en'));
}

async function assertSafeSourceDir(sourceDir: string, realVault: string, realDest: string): Promise<void> {
	const stat = await fs.lstat(sourceDir);
	if (!stat.isDirectory() || stat.isSymbolicLink()) {
		throw new Error('Import source is a symbolic link or not a directory.');
	}
	const realSource = await fs.realpath(sourceDir);
	if (pathsOverlap(realVault, realSource) || pathsOverlap(realDest, realSource)) {
		throw new Error('Import source overlaps the vault or canonical destination.');
	}
}

export async function scanImportableSkills(
	vaultPath: string,
	destinationRoot: string,
	folders: readonly ImportSourceFolder[],
	options?: { manifestPath?: string },
): Promise<ImportScanResult> {
	const [realVault, realDest] = await Promise.all([
		existingRealPath(vaultPath),
		existingRealPath(destinationRoot),
	]);
	const hasManifest = Boolean(options?.manifestPath && await exists(options.manifestPath).catch(() => false));
	const existingFolded = await readExistingEntryNames(realDest);
	const seenFolders = new Set<string>();
	const seenReadyFolded = new Set<string>();
	const candidates: ImportCandidate[] = [];

	for (const folder of folders) {
		if (!folder.path.trim()) continue;
		let realFolder: string;
		try {
			const stat = await fs.stat(folder.path);
			if (!stat.isDirectory()) continue;
			realFolder = await fs.realpath(folder.path);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') continue;
			throw error;
		}
		if (pathsOverlap(realVault, realFolder) || pathsOverlap(realDest, realFolder)) continue;
		if (seenFolders.has(realFolder)) continue;
		seenFolders.add(realFolder);

		const discovered = await discoverSkillDirectories(realFolder, folder.runtime);
		for (const item of discovered) {
			const portableError = validatePortableName(item.name);
			if (portableError) {
				candidates.push({
					name: item.name,
					sourceLabel: folder.label,
					sourceFolder: folder.path,
					sourceDir: item.dir,
					fileCount: 0,
					status: 'invalid',
					reason: portableError,
				});
				continue;
			}
			const folded = item.name.toLowerCase();
			if (existingFolded.has(folded)) {
				let fileCount = 0;
				try {
					fileCount = (await readPackageTree(item.dir, true)).length;
				} catch {
					// Already conflicting in destination; preserve conflict classification.
				}
				candidates.push({
					name: item.name,
					sourceLabel: folder.label,
					sourceFolder: folder.path,
					sourceDir: item.dir,
					fileCount,
					status: 'conflict',
					reason: 'already-in-source',
				});
				continue;
			}
			if (seenReadyFolded.has(folded)) {
				let fileCount = 0;
				try {
					fileCount = (await readPackageTree(item.dir, true)).length;
				} catch {
					// Already duplicated by an earlier ready candidate; preserve duplicate classification.
				}
				candidates.push({
					name: item.name,
					sourceLabel: folder.label,
					sourceFolder: folder.path,
					sourceDir: item.dir,
					fileCount,
					status: 'duplicate',
					reason: 'duplicate-candidate',
				});
				continue;
			}
			const canonicalError = validateCanonicalSkillName(item.name);
			if (canonicalError) {
				candidates.push({
					name: item.name,
					sourceLabel: folder.label,
					sourceFolder: folder.path,
					sourceDir: item.dir,
					fileCount: 0,
					status: 'invalid',
					reason: canonicalError,
				});
				continue;
			}
			let files: PackageFile[];
			try {
				await assertSafeSourceDir(item.dir, realVault, realDest);
				files = await readPackageTree(item.dir, true);
				const pathError = validateRelativePaths(files, item.name);
				if (pathError) throw new Error(pathError);
			} catch (error) {
				candidates.push({
					name: item.name,
					sourceLabel: folder.label,
					sourceFolder: folder.path,
					sourceDir: item.dir,
					fileCount: 0,
					status: 'invalid',
					reason: error instanceof Error ? error.message : String(error),
				});
				continue;
			}
			seenReadyFolded.add(folded);
			candidates.push({
				name: item.name,
				sourceLabel: folder.label,
				sourceFolder: folder.path,
				sourceDir: item.dir,
				fileCount: files.length,
				status: 'ready',
			});
		}
	}

	return { destinationRoot, hasManifest, candidates };
}

export async function importSkillPackages(
	vaultPath: string,
	destinationRoot: string,
	candidates: readonly ImportCandidate[],
	options?: { confineToVault?: boolean },
): Promise<ImportExecutionResult> {
	const [realVault, resolvedDest] = await Promise.all([
		existingRealPath(vaultPath),
		existingRealPath(destinationRoot),
	]);
	if (options?.confineToVault && !isInside(realVault, resolvedDest)) {
		throw new Error('Import destination resolves outside the vault.');
	}
	await fs.mkdir(resolvedDest, { recursive: true });
	const realDest = await fs.realpath(resolvedDest);
	if (options?.confineToVault && !isInside(realVault, realDest)) {
		throw new Error('Import destination resolves outside the vault.');
	}

	const existingFolded = await readExistingEntryNames(realDest);
	const imported: string[] = [];
	const skipped: { name: string; reason: string }[] = [];
	const failed: { name: string; error: string }[] = [];

	for (const candidate of candidates) {
		if (candidate.status !== 'ready') {
			skipped.push({ name: candidate.name, reason: candidate.reason ?? candidate.status });
			continue;
		}
		const nameError = validateCanonicalSkillName(candidate.name);
		if (nameError) {
			failed.push({ name: candidate.name, error: nameError });
			continue;
		}
		const folded = candidate.name.toLowerCase();
		if (existingFolded.has(folded)) {
			skipped.push({ name: candidate.name, reason: 'already-in-source' });
			continue;
		}

		const destDir = path.join(realDest, candidate.name);
		let safeCleanupDir: string | null = null;
		try {
			await assertSafeSourceDir(candidate.sourceDir, realVault, realDest);
			const files = await readPackageTree(candidate.sourceDir, true);
			const pathError = validateRelativePaths(files, candidate.name);
			if (pathError) throw new Error(pathError);

			await fs.mkdir(destDir);
			const realCreated = await fs.realpath(destDir);
			if (!isInside(realDest, realCreated)) {
				throw new Error('Import destination escapes the canonical source.');
			}
			safeCleanupDir = realCreated;

			for (const file of files) {
				const targetFile = path.join(realCreated, file.path);
				await fs.mkdir(path.dirname(targetFile), { recursive: true });
				const resolvedTarget = await existingRealPath(targetFile);
				if (!isInside(realCreated, resolvedTarget)) {
					throw new Error(`Import file escapes the skill directory: ${file.path}`);
				}
				await fs.writeFile(resolvedTarget, file.bytes, { flag: 'wx', mode: file.executable ? 0o755 : 0o644 });
			}
			existingFolded.add(folded);
			imported.push(candidate.name);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (!safeCleanupDir && code === 'EEXIST') {
				existingFolded.add(folded);
				skipped.push({ name: candidate.name, reason: 'already-in-source' });
				continue;
			}
			if (safeCleanupDir) {
				await fs.rm(safeCleanupDir, { recursive: true, force: true }).catch(() => undefined);
			}
			failed.push({
				name: candidate.name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	return { destinationRoot: realDest, imported, skipped, failed };
}

import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { isAbsolutePath, isForeignWindowsAbsolutePath, isInside, pathsOverlap } from '../utils/paths';
import { existingRealPath } from './filesystem';
import { retryFileOperation } from './file-retry';

export interface TargetSnapshotManifest {
	version?: number;
	filesDir?: string;
	entryKind?: 'directory' | 'file';
	skill: string;
	target: string;
	fingerprint?: string;
	createdAt: string;
	files: string[];
}

export interface CreateTargetSnapshotOptions {
	skill: string;
	source: string;
	store: string;
	fingerprint?: string;
	keep?: number;
}

export interface RestoreTargetSnapshotOptions {
	/** When provided, rejects restore targets that overlap the vault. */
	vaultPath?: string;
	/** When provided, rejects restore targets that overlap the canonical source. */
	sharedRoot?: string;
	/** When provided, requires the restore target to sit strictly inside one configured target directory. */
	allowedTargets?: readonly string[];
}

export interface StoredTargetSnapshot {
	directory: string;
	manifest: TargetSnapshotManifest;
}

const MANIFEST = 'manifest.json';
export const SNAPSHOT_FILES_DIR = 'files';
const DEFAULT_KEEP = 5;
const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 10000;

function validSkillSegment(value: string): boolean {
	return Boolean(value) && value !== '.' && value !== '..'
		&& !value.includes('/') && !value.includes('\\') && !value.includes('\0')
		&& !/[<>:"|?*]/.test(value);
}

function isEnoent(error: unknown): boolean {
	return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

function normalizeForComparison(value: string): string {
	return process.platform === 'win32' ? value.toLowerCase() : value;
}

async function copyTree(from: string, to: string, options: { skipRootManifest?: boolean } = {}): Promise<string[]> {
	const rootStat = await fs.lstat(from);
	if (rootStat.isSymbolicLink() || (!rootStat.isDirectory() && !rootStat.isFile())) {
		throw new Error('Snapshot source must be a regular directory or file.');
	}
	await fs.mkdir(to, { recursive: true });
	if (rootStat.isFile()) {
		if (rootStat.size > MAX_SNAPSHOT_BYTES) {
			throw new Error('Snapshot exceeds the 128 MiB / 10000 file limit.');
		}
		const name = path.basename(from);
		await fs.copyFile(from, path.join(to, name));
		return [name];
	}
	const copied: string[] = [];
	let totalBytes = 0;
	const walk = async (dir: string, rel: string) => {
		for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
			if (options.skipRootManifest && rel === '' && entry.name === MANIFEST) continue;
			const sourcePath = path.join(dir, entry.name);
			const targetPath = path.join(to, rel, entry.name);
			if (entry.isSymbolicLink()) {
				throw new Error(`Snapshot contains a symbolic link and cannot be copied safely: ${path.join(rel, entry.name)}`);
			}
			if (entry.isDirectory()) {
				await fs.mkdir(targetPath, { recursive: true });
				await walk(sourcePath, path.join(rel, entry.name));
				continue;
			}
			if (!entry.isFile()) {
				throw new Error(`Snapshot contains a special file and cannot be copied safely: ${path.join(rel, entry.name)}`);
			}
			const stat = await fs.lstat(sourcePath);
			if (!stat.isFile() || stat.isSymbolicLink()) {
				throw new Error(`Snapshot entry changed to an unsafe file type: ${path.join(rel, entry.name)}`);
			}
			totalBytes += stat.size;
			if (totalBytes > MAX_SNAPSHOT_BYTES || copied.length >= MAX_SNAPSHOT_FILES) {
				throw new Error('Snapshot exceeds the 128 MiB / 10000 file limit.');
			}
			await fs.mkdir(path.dirname(targetPath), { recursive: true });
			await fs.copyFile(sourcePath, targetPath);
			copied.push(path.join(rel, entry.name).split(path.sep).join('/'));
		}
	};
	await walk(from, '');
	return copied;
}

async function listSnapshotDirectories(skillDirectory: string): Promise<string[]> {
	try {
		const entries = await fs.readdir(skillDirectory, { withFileTypes: true });
		return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	} catch {
		return [];
	}
}

/**
 * Copies the current target tree into the snapshot store and prunes older
 * snapshots. Snapshots live inside the vault, so they ride the existing sync
 * and never touch the Agent-side directory being copied.
 */
export async function createTargetSnapshot(options: CreateTargetSnapshotOptions): Promise<{ directory: string; files: number }> {
	if (!validSkillSegment(options.skill)) {
		throw new Error(`Invalid skill name for snapshot: ${options.skill}`);
	}
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const rawFingerprint = options.fingerprint ? options.fingerprint.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, '-') : '';
	const suffix = rawFingerprint ? `-${rawFingerprint}` : '';
	const unique = randomUUID().slice(0, 6);
	const directory = path.join(options.store, options.skill, `${stamp}${suffix}-${unique}`);
	const filesDirectory = path.join(directory, SNAPSHOT_FILES_DIR);
	let files: string[];
	try {
		const sourceStat = await fs.lstat(options.source);
		files = await copyTree(options.source, filesDirectory);
		const manifest: TargetSnapshotManifest = {
			version: 2,
			filesDir: SNAPSHOT_FILES_DIR,
			...(sourceStat.isFile() ? { entryKind: 'file' as const } : {}),
			skill: options.skill,
			target: options.source,
			fingerprint: options.fingerprint,
			createdAt: new Date().toISOString(),
			files,
		};
		await fs.writeFile(path.join(directory, MANIFEST), JSON.stringify(manifest, null, '\t') + '\n');
	} catch (error) {
		await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
		throw error;
	}
	await pruneSnapshots(options.store, options.skill, options.keep ?? DEFAULT_KEEP);
	return { directory, files: files.length };
}

/** Keeps the newest `keep` snapshots of one skill; older directories are removed. */
export async function pruneSnapshots(store: string, skill: string, keep = DEFAULT_KEEP): Promise<void> {
	if (!validSkillSegment(skill)) return;
	const skillDirectory = path.join(store, skill);
	const names = await listSnapshotDirectories(skillDirectory);
	for (const name of names.slice(0, Math.max(0, names.length - keep))) {
		await fs.rm(path.join(skillDirectory, name), { recursive: true, force: true });
	}
}

/** The newest snapshot of one skill, or of any skill when none is named. */
export async function latestTargetSnapshot(store: string, skill?: string): Promise<StoredTargetSnapshot | null> {
	const skills = skill ? [skill] : (await listSnapshotDirectories(store));
	const candidates: StoredTargetSnapshot[] = [];
	for (const one of skills) {
		if (!validSkillSegment(one)) continue;
		const names = [...(await listSnapshotDirectories(path.join(store, one)))].reverse();
		for (const name of names) {
			const directory = path.join(store, one, name);
			try {
				const manifest = JSON.parse(await fs.readFile(path.join(directory, MANIFEST), 'utf8')) as TargetSnapshotManifest;
				if (!manifest || typeof manifest !== 'object' || typeof manifest.target !== 'string' || typeof manifest.skill !== 'string' || typeof manifest.createdAt !== 'string') {
					continue;
				}
				candidates.push({ directory, manifest });
				break;
			} catch {
				continue;
			}
		}
	}
	if (candidates.length === 0) return null;
	candidates.sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt));
	return candidates[0] ?? null;
}

async function resolveSafeRestoreTarget(target: string, options: RestoreTargetSnapshotOptions | undefined, entryKind: 'directory' | 'file'): Promise<string> {
	const trimmed = target.trim();
	if (!trimmed || trimmed.includes('\0') || isForeignWindowsAbsolutePath(trimmed) || !isAbsolutePath(trimmed)) {
		throw new Error(`Snapshot target is not a valid local absolute path: ${target}`);
	}
	let existingStat = null;
	try {
		existingStat = await fs.lstat(trimmed);
	} catch (error) {
		if (!isEnoent(error)) throw error;
	}
	if (existingStat) {
		const validType = entryKind === 'file' ? existingStat.isFile() : existingStat.isDirectory();
		if (existingStat.isSymbolicLink() || !validType) {
			throw new Error(`Restore target is a symbolic link or not a ${entryKind}; left unchanged.`);
		}
	}
	const realTarget = await existingRealPath(trimmed);
	if (options?.vaultPath) {
		const realVault = await existingRealPath(options.vaultPath);
		if (pathsOverlap(realVault, realTarget)) {
			throw new Error(`Restore target overlaps the vault: ${target}`);
		}
	}
	if (options?.sharedRoot) {
		const realSource = await existingRealPath(options.sharedRoot);
		if (pathsOverlap(realSource, realTarget)) {
			throw new Error(`Restore target overlaps the canonical skill source: ${target}`);
		}
	}
	if (options?.allowedTargets) {
		const normalizedTarget = normalizeForComparison(realTarget);
		let matched = false;
		for (const candidate of options.allowedTargets) {
			if (!candidate.trim()) continue;
			try {
				const realAllowed = await existingRealPath(candidate);
				if (isInside(realAllowed, realTarget) && normalizeForComparison(realAllowed) !== normalizedTarget) {
					matched = true;
					break;
				}
			} catch {
				continue;
			}
		}
		if (!matched) {
			throw new Error(`Restore target is outside this computer's configured agent targets: ${target}`);
		}
	}
	return realTarget;
}

/**
 * Atomically replaces the recorded target with the snapshot copy via stage,
 * swap, and rollback. Validates the target boundary and rejects symlinks inside
 * either the snapshot or the destination.
 */
export async function restoreTargetSnapshot(
	snapshotDirectory: string,
	options?: RestoreTargetSnapshotOptions,
): Promise<{ files: number; target: string }> {
	const raw: unknown = JSON.parse(await fs.readFile(path.join(snapshotDirectory, MANIFEST), 'utf8'));
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new Error('Invalid snapshot manifest.');
	}
	const manifest = raw as Partial<TargetSnapshotManifest>;
	if (typeof manifest.target !== 'string' || typeof manifest.skill !== 'string' || !validSkillSegment(manifest.skill)) {
		throw new Error('Snapshot manifest is missing a valid skill or target.');
	}
	if (manifest.filesDir !== undefined && manifest.filesDir !== SNAPSHOT_FILES_DIR) {
		throw new Error('Snapshot manifest references an unsupported files directory.');
	}
	if (manifest.entryKind !== undefined && manifest.entryKind !== 'directory' && manifest.entryKind !== 'file') {
		throw new Error('Snapshot manifest references an unsupported entry kind.');
	}
	const entryKind = manifest.entryKind ?? 'directory';
	const realTarget = await resolveSafeRestoreTarget(manifest.target, options, entryKind);
	const isV2 = manifest.filesDir === SNAPSHOT_FILES_DIR;
	const contentRoot = isV2 ? path.join(snapshotDirectory, SNAPSHOT_FILES_DIR) : snapshotDirectory;
	const parent = path.dirname(realTarget);
	await fs.mkdir(parent, { recursive: true });

	if (entryKind === 'file') {
		const sourceFile = path.join(contentRoot, path.basename(realTarget));
		const sourceStat = await fs.lstat(sourceFile);
		if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
			throw new Error('Snapshot file entry is missing or not a regular file.');
		}
		if (sourceStat.size > MAX_SNAPSHOT_BYTES) {
			throw new Error('Snapshot exceeds the 128 MiB / 10000 file limit.');
		}
		const tempFile = path.join(parent, `.skill-switchboard-restore-next-${randomUUID()}`);
		try {
			await fs.copyFile(sourceFile, tempFile);
			let existing = null;
			try {
				existing = await fs.lstat(realTarget);
			} catch (error) {
				if (!isEnoent(error)) throw error;
			}
			if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
				throw new Error('Restore target changed to a symbolic link or non-file; left unchanged.');
			}
			await retryFileOperation(() => fs.rename(tempFile, realTarget));
			return { files: 1, target: manifest.target };
		} finally {
			await fs.rm(tempFile, { force: true }).catch(() => undefined);
		}
	}

	let staging: string | undefined;
	let displaced: string | undefined;
	try {
		staging = await fs.mkdtemp(path.join(parent, `.skill-switchboard-restore-next-`));
		const copied = await copyTree(contentRoot, staging, { skipRootManifest: !isV2 });

		let hadExisting = false;
		try {
			const stat = await fs.lstat(realTarget);
			if (stat.isSymbolicLink() || !stat.isDirectory()) {
				throw new Error('Restore target changed to a symbolic link or non-directory; left unchanged.');
			}
			hadExisting = true;
		} catch (error) {
			if (!isEnoent(error)) throw error;
		}

		try {
			if (hadExisting) {
				const oldPath = path.join(parent, `.skill-switchboard-restore-old-${randomUUID()}`);
				await retryFileOperation(() => fs.rename(realTarget, oldPath));
				displaced = oldPath;
			}
			await retryFileOperation(() => fs.rename(staging!, realTarget));
			staging = undefined;
		} catch (error) {
			if (displaced) {
				await retryFileOperation(() => fs.rename(displaced!, realTarget)).catch(() => undefined);
				displaced = undefined;
			}
			throw error;
		}
		if (displaced) {
			await retryFileOperation(() => fs.rm(displaced!, { recursive: true, force: true })).catch(() => undefined);
		}
		return { files: copied.length, target: manifest.target };
	} finally {
		if (staging) {
			await retryFileOperation(() => fs.rm(staging!, { recursive: true, force: true })).catch(() => undefined);
		}
	}
}

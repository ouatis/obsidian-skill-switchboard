import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { SkillBundle } from './skill-bundle';
import type { RuntimeName } from '../types';
import { materialize } from './package-files';
import { exists, inspectInstall } from './install-state';
import { existingRealPath } from './filesystem';
import { pathsOverlap } from '../utils/paths';
import { snapshotSkillFiles } from './source-catalog';
import { retryFileOperation } from './file-retry';
import { createTargetSnapshot } from './target-snapshot';
import { bundleDigest, recordInstall } from './install-ledger';

const STALE_LOCK_MS = 5 * 60 * 1000;
const MAX_LOCK_BYTES = 4096;

export interface SkillLock {
	release(): Promise<string | null>;
}

export interface InstallOptions {
	isCurrent?: () => boolean;
	/** When set, the displaced target tree is copied here before the swap succeeds. */
	snapshotDirectory?: string;
	/** Test seam: inject a failure after preparation without changing the real filesystem API. */
	beforeCommit?: () => Promise<void>;
	afterDisplace?: () => Promise<void>;
	beforeCleanup?: () => Promise<void>;
	/**
	 * Where install evidence is recorded. Repair passes the snapshot store so a
	 * later sweep can tell a managed copy from a directory the user wrote by hand.
	 */
	ledgerDirectory?: string;
	/** The runtime the copy belongs to. Without it no entry is written. */
	runtime?: RuntimeName;
	/**
	 * How the target is spelled in the settings, which is how the scan finds the
	 * copy again. Without it the resolved directory is recorded instead, and a
	 * target written with a symlink or a short name reads as a different path.
	 */
	targetLabel?: string;
}

export async function safeInstallPath(candidate: string, vault: string, source: string): Promise<string> {
	const [real, realVault, realSource] = await Promise.all([existingRealPath(candidate), existingRealPath(vault), existingRealPath(source)]);
	if (pathsOverlap(realVault, real) || pathsOverlap(realSource, real)) throw new Error(`Distribution target overlaps the vault or canonical skill source: ${candidate}`);
	return real;
}

function isEexist(error: unknown): boolean {
	return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST');
}

function isEnoent(error: unknown): boolean {
	return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

function processMissing(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH');
	}
}

async function isStaleLock(lockPath: string): Promise<boolean> {
	let stat;
	try {
		stat = await fs.lstat(lockPath);
	} catch {
		return false;
	}
	if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_LOCK_BYTES) return false;
	let pid: number | undefined;
	let createdAt: number | undefined;
	try {
		const parsed: unknown = JSON.parse(await fs.readFile(lockPath, 'utf8'));
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			const data = parsed as { pid?: unknown; createdAt?: unknown };
			if (typeof data.pid === 'number') pid = data.pid;
			if (typeof data.createdAt === 'number' && Number.isFinite(data.createdAt)) createdAt = data.createdAt;
		}
	} catch {
		// Legacy empty locks or truncated lock files fall back to mtime age.
	}
	if (pid !== undefined && processMissing(pid)) return true;
	const timestamp = createdAt ?? stat.mtimeMs;
	return Date.now() - timestamp > STALE_LOCK_MS;
}

const CASE_INSENSITIVE_PLATFORM = process.platform === 'win32' || process.platform === 'darwin';

function sameInstallSpelling(left: string, right: string): boolean {
	return CASE_INSENSITIVE_PLATFORM ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export async function assertUnredirectedInstallPath(
	candidate: string,
	vault: string,
	source: string,
	baseTarget?: string,
): Promise<string> {
	const resolved = await safeInstallPath(candidate, vault, source);
	const expected = path.resolve(candidate);
	if (!sameInstallSpelling(resolved, expected)) {
		throw new Error('Installation path was redirected by a link; left unchanged.');
	}
	const root = baseTarget ? path.resolve(baseTarget) : path.dirname(expected);
	const relative = path.relative(root, expected);
	if (relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)) {
		let cursor = root;
		for (const segment of relative.split(path.sep)) {
			if (!segment || segment === '.') continue;
			cursor = path.join(cursor, segment);
			try {
				const stat = await fs.lstat(cursor);
				if (stat.isSymbolicLink()) {
					throw new Error('Installation path was redirected by a link; left unchanged.');
				}
			} catch (error) {
				if (isEnoent(error)) break;
				throw error;
			}
		}
	}
	return resolved;
}

export async function acquireSkillLock(lockPath: string, vault: string, source: string): Promise<SkillLock> {
	const resolvedLock = await assertUnredirectedInstallPath(lockPath, vault, source);
	let handle: fs.FileHandle;
	try {
		handle = await fs.open(lockPath, 'wx');
	} catch (error) {
		if (!isEexist(error) || !await isStaleLock(lockPath)) throw error;
		if (!sameInstallSpelling(await safeInstallPath(lockPath, vault, source).catch(() => ''), path.resolve(lockPath))) throw error;
		const stat = await fs.lstat(lockPath).catch(() => null);
		if (!stat || !stat.isFile() || stat.isSymbolicLink()) throw error;
		await retryFileOperation(() => fs.unlink(lockPath)).catch((unlinkError: unknown) => {
			if (!isEnoent(unlinkError)) throw unlinkError;
		});
		handle = await fs.open(lockPath, 'wx');
	}
	try {
		await handle.writeFile(`${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`, 'utf8');
	} catch {
		// Holding the exclusive file is the lock; metadata is best-effort for stale recovery.
	}
	let released = false;
	return {
		async release(): Promise<string | null> {
			if (released) return null;
			released = true;
			const issues: string[] = [];
			try {
				await handle.close();
			} catch (error) {
				issues.push(error instanceof Error ? error.message : String(error));
			}
			try {
				const safe = await safeInstallPath(lockPath, vault, source).catch(() => '');
				const stat = await fs.lstat(lockPath).catch(() => null);
				if (safe && sameInstallSpelling(safe, resolvedLock) && stat?.isFile() && !stat.isSymbolicLink()) {
					await retryFileOperation(() => fs.unlink(lockPath));
				}
			} catch (error) {
				if (!isEnoent(error)) issues.push(error instanceof Error ? error.message : String(error));
			}
			return issues.length ? `Could not clean up temporary lock file ${path.basename(lockPath)}: ${issues.join('; ')}.` : null;
		},
	};
}

async function verifyPrepared(bundle: SkillBundle, directory: string): Promise<void> {
	const state = await inspectInstall({ ...bundle, directory, legacyFlat: undefined });
	if (state.kind !== 'current') {
		throw new Error('Prepared package changed; original left unchanged.');
	}
}

/** Source wins. Old trees exist only during the swap for rollback, never as history. */
export async function installPackage(bundle: SkillBundle, vault: string, source: string, options: InstallOptions): Promise<{ changed: boolean; files: number; cleanupWarnings?: string[] }> {
	if (options.isCurrent?.() === false) throw new Error('Repair was cancelled before package preparation.');
	await assertUnredirectedInstallPath(bundle.directory, vault, source);
	const initial = await inspectInstall(bundle);
	if (initial.kind === 'current') return { changed: false, files: 0 };
	if (initial.kind === 'blocked') throw new Error(initial.detail);
	const parent = path.dirname(bundle.directory);
	await fs.mkdir(parent, { recursive: true });
	const lockPath = path.join(parent, `.skill-switchboard-${bundle.name}.lock`);
	const lock = await acquireSkillLock(lockPath, vault, source);
	let staging: string | undefined;
	let displaced: string | undefined;
	let legacyDisplaced: string | undefined;
	const earlyWarnings: string[] = [];
	const cleanupWarnings: string[] = [];
	let committed = false;
	try {
		staging = await fs.mkdtemp(path.join(parent, `.skill-switchboard-${bundle.name}-next-`));
		for (const file of bundle.files) {
			const target = path.join(staging, file.path);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.writeFile(target, file.bytes, { flag: 'wx', mode: file.executable ? 0o755 : 0o644 });
		}
		await verifyPrepared(bundle, staging);
		await options.beforeCommit?.();
		await materialize(bundle.sourceFiles);
		const entry = bundle.sourceFiles.find((file) => file.path === 'SKILL.md');
		if (!entry) throw new Error('Source entry is missing.');
		const freshSource = await snapshotSkillFiles(entry.source, source);
		if (JSON.stringify(freshSource) !== JSON.stringify(bundle.sourceFiles)) throw new Error('Source changed during distribution; check again.');
		await verifyPrepared(bundle, staging);
		const now = await inspectInstall(bundle);
		if (now.kind !== initial.kind || now.fingerprint !== initial.fingerprint) throw new Error('Target changed after preview; check and confirm again.');
		await assertUnredirectedInstallPath(bundle.directory, vault, source);
		const hasDirectory = await exists(bundle.directory);
		const hasLegacy = Boolean(bundle.legacyFlat && await exists(bundle.legacyFlat));
		const current = () => options.isCurrent?.() !== false;
		// Snapshot the tree or legacy file the swap is about to displace. A failed snapshot is
		// reported but never blocks distribution; the swap itself still restores
		// the old tree on any failure.
		const snapshotSource = hasDirectory ? bundle.directory : hasLegacy ? bundle.legacyFlat : undefined;
		if (snapshotSource && options.snapshotDirectory) {
			try {
				await createTargetSnapshot({
					skill: bundle.name,
					source: snapshotSource,
					store: options.snapshotDirectory,
					fingerprint: initial.fingerprint,
				});
			} catch (error) {
				earlyWarnings.push(`Target snapshot could not be created; distribution continued without one: ${error instanceof Error ? error.message : String(error)}.`);
			}
		}
		// The leftover names are derived from the same rule that created them,
		// so the reported path can be rebuilt from the configured spelling
		// without parsing a resolved path. The resolved path expands Windows
		// short names and macOS symlinked roots, which produced a path the
		// user could not open.
		let oldName: string | undefined;
		let oldFlatName: string | undefined;
		const displayOf = (name: string): string =>
			bundle.displayParent ? path.join(bundle.displayParent, name) : name;
		try {
			if (hasDirectory) {
				oldName = `.skill-switchboard-${bundle.name}-old-${randomUUID()}`;
				const old = path.join(parent, oldName);
				await retryFileOperation(() => fs.rename(bundle.directory, old), current);
				displaced = old;
			}
			if (hasLegacy && bundle.legacyFlat) {
				oldFlatName = `.skill-switchboard-${bundle.name}-flat-${randomUUID()}`;
				const oldFlat = path.join(parent, oldFlatName);
				await retryFileOperation(() => fs.rename(bundle.legacyFlat!, oldFlat), current);
				legacyDisplaced = oldFlat;
			}
			await options.afterDisplace?.();
			await retryFileOperation(() => fs.rename(staging!, bundle.directory), current); staging = undefined;
		}
		catch (error) {
			const recoveryErrors: string[] = [];
			if (displaced) {
				const leftover = displaced;
				const name = oldName ?? path.basename(leftover);
				try { await retryFileOperation(() => fs.rename(leftover, bundle.directory)); displaced = undefined; }
				catch { recoveryErrors.push(`Original directory preserved at ${displayOf(name)}`); }
			}
			if (legacyDisplaced && bundle.legacyFlat) {
				const leftover = legacyDisplaced;
				const name = oldFlatName ?? path.basename(leftover);
				try { await retryFileOperation(() => fs.rename(leftover, bundle.legacyFlat!)); legacyDisplaced = undefined; }
				catch { recoveryErrors.push(`Legacy entry preserved at ${displayOf(name)}`); }
			}
			if (recoveryErrors.length) throw Object.assign(new Error(`Swap failed; automatic restoration could not finish. ${recoveryErrors.join('; ')}.`), { cause: error });
			throw error;
		}
		committed = true;
		try {
			await options.beforeCleanup?.();
			if (displaced) {
				if (await safeInstallPath(displaced, vault, source) !== path.resolve(displaced)) throw new Error('Temporary old directory was redirected.');
				await retryFileOperation(() => fs.rm(displaced!, { recursive: true, force: true }));
			}
			if (legacyDisplaced) {
				if (await safeInstallPath(legacyDisplaced, vault, source) !== path.resolve(legacyDisplaced)) throw new Error('Temporary legacy entry was redirected.');
				await retryFileOperation(() => fs.unlink(legacyDisplaced!));
			}
		} catch (error) {
			// Report the leftovers in the configured spelling of the target, so
			// the path the user is told to check is one they can open. The
			// resolved path expands Windows short names and macOS symlinked
			// roots; the files themselves never move.
			const leftovers: string[] = [];
			if (displaced) leftovers.push(displayOf(oldName ?? path.basename(displaced)));
			if (legacyDisplaced) leftovers.push(displayOf(oldFlatName ?? path.basename(legacyDisplaced)));
			cleanupWarnings.push(`Canonical copy installed, but temporary old-file cleanup failed: ${error instanceof Error ? error.message : String(error)}. Check ${leftovers.join('; ')}.`);
		}
		// The ledger is what makes a later sweep able to tell a copy this plugin
		// installed from a directory the user wrote by hand. A failed write is
		// reported but never undoes the copy that is already in place.
		if (options.runtime) {
			try {
				await recordInstall(options.ledgerDirectory, {
					skill: bundle.name,
					runtime: options.runtime,
					target: options.targetLabel ?? path.resolve(bundle.directory),
					copy: path.resolve(bundle.directory),
					fingerprint: bundleDigest(bundle),
					installedAt: new Date().toISOString(),
				});
			} catch (error) {
				cleanupWarnings.push(`Install ledger could not be updated; this copy is installed but not recorded as managed: ${error instanceof Error ? error.message : String(error)}.`);
			}
		}
	} finally {
		try {
			if (staging && await exists(staging).catch(() => false)) {
				const resolved = await safeInstallPath(staging, vault, source).catch(() => null);
				if (resolved === path.resolve(staging)) await retryFileOperation(() => fs.rm(staging!, { recursive: true, force: true })).catch(() => undefined);
			}
		} finally {
			const lockWarning = await lock.release();
			if (lockWarning) cleanupWarnings.push(lockWarning);
		}
	}
	if (!committed) throw new Error('Package installation did not complete.');
	return { changed: true, files: bundle.files.length, cleanupWarnings: [...earlyWarnings, ...cleanupWarnings] };
}

import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { isInside } from '../utils/paths';
import { scalarFrontmatter } from '../utils/frontmatter';

export interface SourceFile { path: string; source: string; sha256: string; executable: boolean }
export interface PackageFile { path: string; bytes: Buffer; executable: boolean }
export const PACKAGE_MARKER = '.skill-switchboard.json';
const OMIT = new Set(['.git', '.DS_Store', 'node_modules', '__pycache__']);
const MAX_BYTES = 128 * 1024 * 1024;
export const digest = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** No links, special files, silent truncation, or partial reads in installable packages. */
export async function readPackageTree(root: string, source = false, includeLegacyMarker = false): Promise<PackageFile[]> {
	const files: PackageFile[] = [];
	let bytes = 0;
	async function visit(directory: string): Promise<void> {
		for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
			if ((!includeLegacyMarker && directory === root && entry.name === PACKAGE_MARKER) || entry.name === '.DS_Store' || (source && OMIT.has(entry.name))) continue;
			const full = path.join(directory, entry.name);
			if (entry.isSymbolicLink()) throw new Error(`Package contains a symbolic link: ${full}`);
			if (entry.isDirectory()) { await visit(full); continue; }
			if (!entry.isFile()) throw new Error(`Package contains a special file: ${full}`);
			const stat = await fs.lstat(full);
			if (stat.isSymbolicLink()) throw new Error(`Package contains a symbolic link: ${full}`);
			if (!stat.isFile()) throw new Error(`Package contains a special file: ${full}`);
			if (bytes + stat.size > MAX_BYTES || files.length >= 10000) throw new Error('Skill package exceeds the 128 MiB / 10000 file limit.');
			const content = await fs.readFile(full);
			bytes += content.length;
			if (bytes > MAX_BYTES) throw new Error('Skill package exceeds the 128 MiB / 10000 file limit.');
			files.push({ path: path.relative(root, full).replaceAll(path.sep, '/'), bytes: content, executable: Boolean(stat.mode & 0o111) });
		}
	}
	await visit(root);
	return files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

export function fileHashes(files: PackageFile[]): Record<string, string> {
	const entries: [string, string][] = files.map((file) => [file.path, digest(Buffer.concat([Buffer.from(file.executable ? 'x' : '-'), file.bytes]))]);
	return Object.fromEntries<string>(entries.sort(([a], [b]) => a.localeCompare(b, 'en')));
}

export async function sourceTree(root: string): Promise<SourceFile[]> {
	return (await readPackageTree(root, true)).map((file) => ({ path: file.path, source: path.join(root, file.path), sha256: digest(file.bytes), executable: file.executable }));
}

function stripFencedCode(text: string): string {
	let fence: { character: string; length: number } | undefined;
	return text.split(/\r?\n/).map((line) => {
		const delimiter = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
		if (delimiter) {
			const token = delimiter[1]!;
			if (!fence) fence = { character: token[0]!, length: token.length };
			else if (token[0] === fence.character && token.length >= fence.length && !delimiter[2]?.trim()) fence = undefined;
			return '';
		}
		return fence ? '' : line;
	}).join('\n');
}

/** Link-shaped regex/code examples are not Markdown resource declarations. */
function markdownProse(text: string): string {
	return stripFencedCode(text).replace(/(`+)([^\n]+?)\1/g, '');
}

const absent = (error: unknown): boolean => Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');

/** Legacy cards become full documents, with the explicitly referenced local file closure. */
export async function cardFiles(entry: string, root: string): Promise<SourceFile[]> {
	const realRoot = await fs.realpath(root);
	const pending: Array<{ file: string; from?: string; raw?: string; optional?: boolean }> = [{ file: entry }];
	const seen = new Map<string, SourceFile>();
	let realEntry: string | null = null;
	let total = 0;
	while (pending.length) {
		const item = pending.pop()!;
		const { file } = item;
		const linkStat = await fs.lstat(file).catch((error: unknown) => {
			if (absent(error)) return null;
			throw error;
		});
		if (!linkStat) {
			if (item.optional) continue;
			throw new Error(item.from && item.raw ? `Missing skill reference "${item.raw}" referenced from "${item.from}".` : `Missing skill file: ${file}`);
		}
		if (linkStat.isSymbolicLink()) throw new Error(`Symbolic skill reference: ${file}`);
		const real = await fs.realpath(file);
		if (!isInside(realRoot, real)) throw new Error(`Skill reference escapes its source: ${file}`);
		if (realEntry === null) realEntry = real;
		if (seen.has(real)) continue;
		const stat = await fs.stat(real);
		if (!stat.isFile()) throw new Error(`Skill reference is not a file: ${file}`);
		if (total + stat.size > MAX_BYTES || seen.size >= 10000) throw new Error('Skill references exceed the package limit.');
		const bytes = await fs.readFile(real);
		total += bytes.length;
		if (total > MAX_BYTES) throw new Error('Skill references exceed the package limit.');
		const relativeSelf = path.relative(realRoot, real).replaceAll(path.sep, '/');
		seen.set(real, { path: real === realEntry ? 'SKILL.md' : relativeSelf, source: real, sha256: digest(bytes), executable: Boolean(stat.mode & 0o111) });
		if (!real.endsWith('.md')) continue;
		const text: string = bytes.toString('utf8');
		if (real === realEntry) {
			const metadata = scalarFrontmatter(text);
			if (metadata.package_path) {
				const rawPath = metadata.package_path.replaceAll('\\', '/').trim();
				const normalized = path.posix.normalize(rawPath).replace(/\/+$/, '');
				if (!rawPath || rawPath.startsWith('/') || rawPath.startsWith('~') || /^[a-z]+:/i.test(rawPath)
					|| !normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
					throw new Error('Invalid bundled package_path.');
				}
				const packageRoot = await fs.realpath(path.join(realRoot, normalized));
				if (!isInside(realRoot, packageRoot)) throw new Error('Bundled package escapes the source.');
				for (const resource of await sourceTree(packageRoot)) seen.set(resource.source, { ...resource, path: `${normalized}/${resource.path}` });
			}
			if (metadata.package_manifest) pending.push({ file: path.resolve(realRoot, metadata.package_manifest), from: relativeSelf, raw: metadata.package_manifest });
		}
		const enqueue = (link: string, optional: boolean): void => {
			if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(link)) return;
			const rawLink = link.split('#')[0] ?? '';
			let relative: string;
			try { relative = decodeURIComponent(rawLink); }
			catch { relative = rawLink; }
			if (!relative) return;
			const candidate = relative.startsWith('references/') ? path.resolve(realRoot, relative) : path.resolve(path.dirname(real), relative);
			pending.push({ file: candidate, from: relativeSelf, raw: link, optional });
		};
		for (const match of markdownProse(text).matchAll(/\]\(<?([^\s)>]+)>?(?:\s+"[^"]*")?\)/g)) enqueue(match[1]!, false);
		// Only a complete package-relative token outside fenced code blocks, never the
		// tail of ~/tools/scripts/x.py or another repo's unbundled path mention.
		for (const match of stripFencedCode(text).matchAll(/(?:^|[^\w./\\~:-])((?:references|scripts|assets)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+)/g)) enqueue(match[1]!, true);
	}
	return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

export const MATERIALIZE_CONCURRENCY = 32;

export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
	if (!Number.isInteger(limit) || limit < 1) throw new Error('Concurrency limit must be a positive integer.');
	const results = new Array<R>(items.length);
	let next = 0;
	let failed = false;
	let failure: unknown;
	async function worker(): Promise<void> {
		while (!failed) {
			const index = next++;
			if (index >= items.length) return;
			try {
				results[index] = await mapper(items[index]!, index);
			} catch (error) {
				if (!failed) {
					failed = true;
					failure = error;
				}
				return;
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
	if (failed) throw failure;
	return results;
}

export async function materialize(files: SourceFile[]): Promise<PackageFile[]> {
	return mapWithConcurrency(files, MATERIALIZE_CONCURRENCY, async (file) => {
		const stat = await fs.lstat(file.source);
		if (stat.isSymbolicLink() || await fs.realpath(file.source) !== file.source) throw new Error('Source changed to a symbolic link; check again.');
		if (!stat.isFile() || Boolean(stat.mode & 0o111) !== file.executable) throw new Error('Source changed during distribution; check again.');
		const bytes = await fs.readFile(file.source);
		if (digest(bytes) !== file.sha256) throw new Error('Source changed during distribution; check again.');
		return { path: file.path, bytes, executable: file.executable };
	});
}

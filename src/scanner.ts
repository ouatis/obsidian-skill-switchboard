import { App } from 'obsidian';
import { createHash } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { IndexedSkill, SkillRoot } from './types';
import { resolveConfiguredPath } from './utils/paths';
import { normalizeVaultPath } from './utils/vault-paths';
import { scalarFrontmatter, splitFrontmatter } from './utils/frontmatter';

export interface SkillIndex {
	skills: IndexedSkill[];
	errors: string[];
	scannedAt: number;
}

interface SkillDocument {
	name: string;
	description: string;
	frontmatter: Record<string, string>;
}

export async function scanConfiguredRoots(
	app: App,
	roots: SkillRoot[],
): Promise<SkillIndex> {
	const skills: IndexedSkill[] = [];
	const errors: string[] = [];

	for (const root of roots.filter((candidate) => candidate.enabled && candidate.path.trim())) {
		try {
			if (root.kind === 'vault') {
				await scanVaultRoot(app, root, skills, errors);
			} else {
				await scanExternalRoot(root, skills, getVaultBasePath(app), errors);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			errors.push(`${root.label || root.path}: ${message}`);
		}
	}

	return { skills, errors, scannedAt: Date.now() };
}

async function scanVaultRoot(
	app: App,
	root: SkillRoot,
	output: IndexedSkill[],
	errors: string[],
): Promise<void> {
	const normalized = normalizeVaultPath(root.path.trim());
	const rootPath = normalized === '.' ? '' : normalized;
	const prefix = rootPath ? `${rootPath}/` : '';
	const toRelative = (filePath: string) => (prefix ? filePath.slice(prefix.length) : filePath);
	const files = app.vault
		.getMarkdownFiles()
		.filter((file) => {
			if (prefix && !file.path.startsWith(prefix)) return false;
			const relativePath = toRelative(file.path);
			return isSkillFileName(file.name) || isDirectMarkdownFile(relativePath);
		});
	const contents = new Map<string, string>();
	for (const file of files.filter((candidate) => isDirectMarkdownFile(toRelative(candidate.path)))) {
		try {
			contents.set(file.path, await app.vault.read(file));
		} catch (error) {
			errors.push(`${file.path}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const packages = declaredPackagePaths([...contents.entries()]);

	for (const file of files) {
		const relativePath = toRelative(file.path);
		if (isPackageResource(relativePath, packages)) continue;
		let content = contents.get(file.path);
		if (content === undefined) {
			try {
				content = await app.vault.read(file);
			} catch (error) {
				errors.push(`${file.path}: ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
		}
		output.push(
			toIndexedSkill(
				root,
				file.path,
				relativePath,
				content,
			),
		);
	}
}

async function safeStat(targetPath: string): Promise<Stats | null> {
	try {
		return await fs.stat(targetPath);
	} catch {
		return null;
	}
}

async function scanExternalRoot(
	root: SkillRoot,
	output: IndexedSkill[],
	basePath: string,
	errors: string[],
): Promise<void> {
	const rootPath = resolveConfiguredPath(root.path, basePath);
	const entries = await fs.readdir(rootPath, { withFileTypes: true });
	const contents = new Map<string, string>();
	for (const entry of entries) {
		if (!entry.name.toLowerCase().endsWith('.md')) continue;
		const filePath = path.join(rootPath, entry.name);
		const isFile = entry.isFile() || (entry.isSymbolicLink() && Boolean((await safeStat(filePath))?.isFile()));
		if (!isFile) continue;
		try {
			contents.set(filePath, await fs.readFile(filePath, 'utf8'));
		} catch (error) {
			errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const packages = declaredPackagePaths([...contents.entries()]);
	const skillFiles = await findSkillFiles(rootPath, packages, '', new Set<string>(), errors);
	for (const filePath of skillFiles) {
		let content = contents.get(filePath);
		if (content === undefined) {
			try {
				content = await fs.readFile(filePath, 'utf8');
			} catch (error) {
				errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
		}
		const relativePath = path.relative(rootPath, filePath).replaceAll(path.sep, '/');
		output.push(
			toIndexedSkill(root, filePath, relativePath, content),
		);
	}
}

function getVaultBasePath(app: App): string {
	const adapter = app.vault.adapter as { getBasePath?: () => string };
	return adapter.getBasePath?.() ?? process.cwd();
}

async function findSkillFiles(
	directory: string,
	packages: string[],
	relativeDirectory = '',
	visited = new Set<string>(),
	errors?: string[],
): Promise<string[]> {
	let realDirectory: string;
	try {
		realDirectory = await fs.realpath(directory);
	} catch {
		return [];
	}
	if (visited.has(realDirectory)) return [];
	visited.add(realDirectory);
	let entries;
	try {
		entries = await fs.readdir(directory, { withFileTypes: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') {
			if (code === 'EACCES' || code === 'EPERM') {
				errors?.push(`${directory}: ${error instanceof Error ? error.message : String(error)}`);
			}
			return [];
		}
		throw error;
	}
	const files: string[] = [];
	for (const entry of entries) {
		if (entry.name === '.git' || entry.name === 'node_modules') continue;
		const entryPath = path.join(directory, entry.name);
		const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
		let isDirectory = entry.isDirectory();
		let isFile = entry.isFile();
		if (entry.isSymbolicLink()) {
			const targetStat = await safeStat(entryPath);
			if (!targetStat) continue;
			isDirectory = targetStat.isDirectory();
			isFile = targetStat.isFile();
		}
		if (isPackageResource(relativePath, packages, isDirectory)) continue;
		if (isDirectory) {
			files.push(...(await findSkillFiles(entryPath, packages, relativePath, visited, errors)));
		} else if (
			isFile &&
			(isSkillFileName(entry.name) || (!relativeDirectory && entry.name.toLowerCase().endsWith('.md')))
		) {
			files.push(entryPath);
		}
	}
	return files;
}

/** Explicit dependencies are resources, not extra skill installations. */
function declaredPackagePaths(documents: [string, string][]): string[] {
	const packages = new Set<string>();
	for (const [filePath, content] of documents) {
		const value = parseSkillDocument(content, filePath).frontmatter.package_path;
		if (!value) continue;
		const raw = value.trim().replaceAll('\\', '/');
		const relativePath = path.posix.normalize(raw).replace(/\/$/, '');
		if (
			!relativePath || relativePath === '.' || relativePath === '..' ||
			relativePath.startsWith('../') || raw.startsWith('/') || raw.startsWith('~') ||
			/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.includes('\0')
		) {
			throw new Error(`Invalid package_path in ${path.basename(filePath)}: use a directory relative to the skill root.`);
		}
		packages.add(relativePath);
	}
	return [...packages];
}

function isPackageResource(relativePath: string, packages: string[], isDirectory = false): boolean {
	return packages.some((directory) =>
		(isDirectory && relativePath === directory) || relativePath.startsWith(`${directory}/`),
	);
}

function toIndexedSkill(
	root: SkillRoot,
	filePath: string,
	relativePath: string,
	content: string,
): IndexedSkill {
	const document = parseSkillDocument(content, filePath);
	return {
		id: `${root.id}:${relativePath}`,
		name: document.name,
		description: document.description,
		rootLabel: root.label || root.path,
		rootKind: root.kind,
		path: filePath,
		relativePath,
		sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
		frontmatter: document.frontmatter,
	};
}

function parseSkillDocument(content: string, filePath: string): SkillDocument {
	const frontmatter = scalarFrontmatter(content);
	const { body } = splitFrontmatter(content);
	const lines = body.split(/\r?\n/);
	const headingIndex = lines.findIndex((line) => /^#\s+/.test(line));
	const headingLine = headingIndex >= 0 ? lines[headingIndex] : undefined;
	const heading = headingLine ? headingLine.replace(/^#\s+/, '').trim() : '';
	const paragraph = extractFirstParagraph(lines, headingIndex);
	const basename = path.basename(filePath, path.extname(filePath));
	const fallbackName = basename.toLowerCase() === 'skill' ? path.basename(path.dirname(filePath)) : basename;
	return {
		name:
			frontmatter.name ||
			frontmatter.title ||
			heading ||
			fallbackName,
		description: frontmatter.description ?? paragraph,
		frontmatter,
	};
}

function extractFirstParagraph(lines: string[], headingIndex: number): string {
	const start = headingIndex >= 0 ? headingIndex + 1 : 0;
	const paragraphLines: string[] = [];
	for (const line of lines.slice(start)) {
		if (/^#{1,6}\s+/.test(line)) break;
		if (!line.trim()) {
			if (paragraphLines.length > 0) break;
			continue;
		}
		if (/^[-*+]\s+/.test(line) || /^\d+[.)]\s+/.test(line)) break;
		paragraphLines.push(line.trim());
	}
	return paragraphLines.join(' ');
}

function isSkillFileName(fileName: string): boolean {
	return fileName.toLowerCase() === 'skill.md';
}

function isDirectMarkdownFile(relativePath: string): boolean {
	return !relativePath.includes('/') && relativePath.toLowerCase().endsWith('.md');
}

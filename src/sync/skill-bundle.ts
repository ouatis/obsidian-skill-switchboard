import path from 'node:path';
import type { RuntimeName } from '../types';
import type { ManifestSkill, SyncManifestSnapshot } from './manifest';
import { agentMetadataFor, loadRuntimeSkills, yamlQuoted } from './templates';
import { materialize, type PackageFile, type SourceFile } from './package-files';

export interface SkillBundle { name: string; directory: string; files: PackageFile[]; sourceFiles: SourceFile[]; legacyFlat?: string; displayParent?: string }

/** The destination contains the instructions themselves, never a pointer to the source document. */
export async function skillBundle(snapshot: SyncManifestSnapshot, runtime: RuntimeName, target: string, source: ManifestSkill, displayTarget = target): Promise<SkillBundle> {
	if (source.packageError) throw new Error(source.packageError);
	if (!source.files?.length) throw new Error(`No complete package snapshot: ${source.name}`);
	const skill = loadRuntimeSkills({ ...snapshot, skills: [source] }, runtime)[0];
	if (!skill) throw new Error(`Skill is not enabled for ${runtime}: ${source.name}`);
	const files = await materialize(source.files);
	const entry = files.find((file) => file.path === 'SKILL.md');
	if (!entry) throw new Error(`Missing SKILL.md: ${source.name}`);
	if (path.basename(source.sharedPath) !== 'SKILL.md') {
		const text = entry.bytes.toString('utf8');
		const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
		const rest = (match?.[1] ?? '').replace(/^(?:name|description):[^\n]*(?:\n[ \t]+[^\n]*)*/gm, '').trim();
		const body = match ? text.slice(match[0].length) : text;
		entry.bytes = Buffer.from(`---\nname: ${skill.name}\ndescription: "${yamlQuoted(skill.description)}"\n${rest ? rest + '\n' : ''}---\n${body}`);
	}
	if (runtime === 'codex' && !files.some((file) => file.path.toLowerCase() === 'agents/openai.yaml')) {
		files.push({ path: 'agents/openai.yaml', bytes: Buffer.from(agentMetadataFor(skill)), executable: false });
	}
	const seenFiles = new Set<string>();
	const seenDirs = new Map<string, string>();
	for (const file of files) {
		const parts = file.path.split('/');
		if (file.path.startsWith('/') || file.path.includes('\\') || parts.some((part) => !part || part === '.' || part === '..' || /[<>:"|?*]/.test(part) || [...part].some((character) => character.charCodeAt(0) < 32) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error(`Non-portable skill file: ${file.path}`);
		const folded = file.path.toLowerCase();
		if (seenFiles.has(folded) || seenDirs.has(folded)) throw new Error(`Duplicate skill file: ${file.path}`);
		seenFiles.add(folded);
		let prefix = '';
		for (let index = 0; index < parts.length - 1; index++) {
			prefix = prefix ? `${prefix}/${parts[index]!}` : parts[index]!;
			const foldedPrefix = prefix.toLowerCase();
			if (seenFiles.has(foldedPrefix)) throw new Error(`Duplicate skill file: ${file.path}`);
			const prior = seenDirs.get(foldedPrefix);
			if (prior && prior !== prefix) throw new Error(`Case-colliding directory in skill package: ${prefix}`);
			seenDirs.set(foldedPrefix, prefix);
		}
	}
	return {
		name: skill.name,
		directory: path.join(target, ...(runtime === 'hermes' ? [skill.category] : []), skill.name),
		files: files.sort((a, b) => a.path.localeCompare(b.path, 'en')),
		sourceFiles: source.files,
		...(runtime === 'dsh' ? { legacyFlat: path.join(target, `${skill.name}.md`) } : {}),
		// Where the package sits, spelled the way the user spelled it. The
		// resolved target is what the filesystem needs — Windows short names
		// and macOS symlinked temp roots both expand — but a path reported
		// back to the user has to be one they can open.
		displayParent: path.join(displayTarget, ...(runtime === 'hermes' ? [skill.category] : [])),
	};
}

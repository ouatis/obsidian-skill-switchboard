import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isInside, pathsOverlap, resolveConfiguredPath } from '../utils/paths';
import type { ManifestLocation } from './source';
import { checkResources, type ResourceCheck } from './resources';
import { RUNTIME_NAMES, type RuntimeName } from '../types';
import type { AdapterCheckResult } from './result';
import { captureSkillFiles, discoverSkills } from './source-catalog';
import type { SourceFile } from './package-files';
import { scalarFrontmatter } from '../utils/frontmatter';
import { existingRealPath } from './filesystem';

export const RUNTIMES: RuntimeName[] = [...RUNTIME_NAMES];
export { isInside, pathsOverlap };
export type AdapterMetadata = Record<string, unknown>;
export interface RuntimeValidationPolicy { retiredNames: string[]; forbiddenLiterals: string[]; rejectExampleAbsolutePath: boolean }

export interface ManifestSkill {
	name: string;
	sharedFile: string;
	sharedPath: string;
	sharedText: string;
	files?: SourceFile[];
	packageError?: string;
	adapters: Partial<Record<RuntimeName, AdapterMetadata | boolean | null>>;
}

export interface SyncManifestSnapshot {
	path: string;
	vaultPath: string;
	sharedRoot: string;
	sharedPrefix: string;
	skillCount: number;
	runtimes: RuntimeName[];
	runtimePolicies: Record<RuntimeName, RuntimeValidationPolicy>;
	skills: ManifestSkill[];
	resources?: ResourceCheck;
}

export interface ManifestCheckResult extends AdapterCheckResult {
	snapshot: SyncManifestSnapshot | null;
	resources?: ResourceCheck;
}

export function sameSourceSnapshot(left: SyncManifestSnapshot, right: SyncManifestSnapshot): boolean {
	return left.path === right.path && left.sharedRoot === right.sharedRoot && left.vaultPath === right.vaultPath
		&& JSON.stringify(left.skills) === JSON.stringify(right.skills)
		&& JSON.stringify(left.runtimePolicies) === JSON.stringify(right.runtimePolicies)
		&& JSON.stringify(left.resources) === JSON.stringify(right.resources);
}

export async function inspectManifest(vaultPath: string, location?: ManifestLocation): Promise<ManifestCheckResult> {
	try {
		const resolvedVault = await fs.realpath(vaultPath);
		const sharedRoot = await fs.realpath(resolveConfiguredPath(location?.sharedRoot ?? 'skills', resolvedVault));
		if (location?.confineToVault && !isInside(resolvedVault, sharedRoot)) {
			throw new Error(`Vault skills root resolves outside the vault: ${location.sharedRoot}`);
		}
		const configuredManifest = resolveConfiguredPath(location?.manifestPath ?? 'skills-manifest.json', resolvedVault);
		const manifestPath = await existingRealPath(configuredManifest);
		if (location?.confineToVault && !isInside(resolvedVault, manifestPath)) {
			throw new Error(`Vault skills manifest resolves outside the vault: ${location.manifestPath}`);
		}
		let value: unknown;
		try {
			value = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
		} catch (error) {
			if (!isRecord(error) || error.code !== 'ENOENT' || location?.manifestRequired) throw error;
			const discovered = await discoverSkills(sharedRoot);
			value = { schema_version: 1, total_skills: discovered.length, skills: discovered };
		}
		const relativeRoot = path.relative(resolvedVault, sharedRoot).replaceAll(path.sep, '/');
		const sharedPrefix = isInside(resolvedVault, sharedRoot) && relativeRoot ? `${relativeRoot}/` : '';
		if (!isRecord(value) || !Array.isArray(value.skills)) throw new Error('Manifest must contain a skills array.');
		if (value.schema_version !== 1) throw new Error('Unsupported manifest schema_version; expected 1.');
		if (value.skills.length === 0) throw new Error('Manifest contains no skills; a zero-skill check is not success.');
		if (value.total_skills !== undefined && value.total_skills !== value.skills.length) throw new Error('Manifest total_skills does not match its skills array.');
		if (value.adapter_defaults !== undefined && !isRecord(value.adapter_defaults)) throw new Error('Invalid adapter_defaults.');
		const defaults = value.adapter_defaults ?? {};
		for (const [runtime, config] of Object.entries(defaults)) {
			if (!RUNTIMES.includes(runtime as RuntimeName) || !isRecord(config)) throw new Error(`Invalid adapter default: ${runtime}`);
		}

		const skills: ManifestSkill[] = [];
		const names = new Set<string>();
		for (const [index, skill] of value.skills.entries()) {
			if (!isRecord(skill) || typeof skill.name !== 'string' || skill.name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name)) {
				throw new Error(`Manifest skill #${index + 1} has an invalid name.`);
			}
			if (names.has(skill.name)) throw new Error(`Duplicate skill name: ${skill.name}`);
			names.add(skill.name);
			if (typeof skill.shared_file !== 'string') throw new Error(`Missing shared_file: ${skill.name}`);
			const sharedFile = sharedPrefix && skill.shared_file.startsWith(sharedPrefix)
				? skill.shared_file.slice(sharedPrefix.length) : skill.shared_file;
			if (!sharedFile.endsWith('.md') || sharedFile.includes('\\') || sharedFile.startsWith('/') || sharedFile.split('/').includes('..') || /^[a-z]:/i.test(sharedFile)) {
				throw new Error(`shared_file must name a relative Markdown skill: ${skill.shared_file}`);
			}
			const sharedPath = await fs.realpath(path.join(sharedRoot, sharedFile));
			if (!isInside(sharedRoot, sharedPath)) throw new Error(`Canonical skill escapes shared root: ${sharedFile}`);
			const adapters: ManifestSkill['adapters'] = {};
			if (skill.adapters !== undefined && !isRecord(skill.adapters)) throw new Error(`Invalid adapters: ${skill.name}`);
			for (const [runtime, config] of Object.entries(skill.adapters ?? {})) {
				if (!RUNTIMES.includes(runtime as RuntimeName)) throw new Error(`Unknown runtime: ${runtime}`);
				if (config !== null && typeof config !== 'boolean' && !isRecord(config)) {
					throw new Error(`Invalid adapters.${runtime}: ${skill.name}`);
				}
				adapters[runtime as RuntimeName] = config === false || config === null ? config
					: { ...(isRecord(defaults[runtime]) ? defaults[runtime] : {}), ...(isRecord(config) ? config : {}) };
			}
			const loaded = { name: skill.name, sharedFile, sharedPath, sharedText: await fs.readFile(sharedPath, 'utf8'), adapters };
			if (path.basename(sharedPath) === 'SKILL.md') {
				const metadata = scalarFrontmatter(loaded.sharedText);
				if (metadata.name !== skill.name || !metadata.description?.trim() || metadata.description.length > 1024) throw new Error(`Invalid name or description in ${sharedFile}.`);
			}
			await captureSkillFiles(loaded, sharedRoot);
			skills.push(loaded);
		}
		const snapshot: SyncManifestSnapshot = {
			path: manifestPath, vaultPath: resolvedVault, sharedRoot, sharedPrefix, skillCount: skills.length, skills,
			runtimePolicies: readValidationPolicies(value.validation_policy),
			runtimes: RUNTIMES.filter((runtime) => skills.some((skill) => adapterFor(skill, runtime) !== null)),
		};
		const resources = await checkResources(snapshot, location?.packageRegistryPath);
		snapshot.resources = resources;
		return { status: 'passed', output: `[manifest] PASS\nLoaded ${skills.length} skill(s) from ${manifestPath}.`, exitCode: 0, snapshot, resources };
	} catch (error) {
		return { status: 'failed', output: `[manifest] FAIL\n${formatError(error)}`, exitCode: 1, snapshot: null };
	}
}

export function adapterFor(skill: ManifestSkill, runtime: RuntimeName): AdapterMetadata | null {
	if (runtime === 'antigravity') {
		if (skill.adapters.antigravity === false || skill.adapters.antigravity === null) return null;
		// Python uses truthiness here: an empty object falls through to the next adapter.
		for (const key of ['antigravity', 'opencode', 'codex'] as const) {
			const value = skill.adapters[key];
			if (value === true) return {};
			if (isRecord(value) && Object.keys(value).length > 0) return value;
		}
		return {};
	}
	if (runtime === 'custom') {
		const value = skill.adapters.custom;
		if (value === false || value === null) return null;
		return isRecord(value) ? value : {};
	}
	const value = skill.adapters[runtime];
	return value === true ? {} : isRecord(value) ? value : null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function formatError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function readValidationPolicies(value: unknown): Record<RuntimeName, RuntimeValidationPolicy> {
	if (value !== undefined && !isRecord(value)) throw new Error('Invalid validation_policy.');
	const policies = isRecord(value) ? value : {};
	for (const [name, policy] of Object.entries(policies)) {
		if ((name !== 'default' && !RUNTIMES.includes(name as RuntimeName)) || !isRecord(policy)) throw new Error(`Invalid validation policy: ${name}`);
	}
	return Object.fromEntries(RUNTIMES.map((runtime) => {
		const policy = { ...(isRecord(policies.default) ? policies.default : {}), ...(isRecord(policies[runtime]) ? policies[runtime] : {}) };
		const list = (key: string): string[] => {
			const values = policy[key] ?? [];
			if (!Array.isArray(values) || values.length > 100 || !values.every((item) => typeof item === 'string' && item.length > 0 && item.length < 512)) throw new Error(`Invalid ${key} in validation_policy.`);
			return values as string[];
		};
		if (policy.reject_example_absolute_path !== undefined && typeof policy.reject_example_absolute_path !== 'boolean') throw new Error('Invalid example-path policy.');
		return [runtime, { retiredNames: list('retired_names'), forbiddenLiterals: list('forbidden_literals'), rejectExampleAbsolutePath: policy.reject_example_absolute_path === true }];
	})) as Record<RuntimeName, RuntimeValidationPolicy>;
}

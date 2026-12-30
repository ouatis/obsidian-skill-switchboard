import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'switchboard-import-'));
async function write(file, content, mode) {
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, content);
	if (mode !== undefined) await fs.chmod(file, mode);
}

try {
	const bundle = path.join(temporary, 'import-skills.cjs');
	await esbuild.build({
		entryPoints: [path.join(repo, 'src/sync/import-skills.ts')],
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outfile: bundle,
		logLevel: 'silent',
	});
	const { scanImportableSkills, importSkillPackages } = await import(pathToFileURL(bundle).href);

	const vault = path.join(temporary, 'vault');
	const destination = path.join(vault, 'skills');
	const claude = path.join(temporary, 'claude-skills');
	const codex = path.join(temporary, 'codex-skills');
	const hermes = path.join(temporary, 'hermes-skills');
	const manifestPath = path.join(vault, 'skills-manifest.json');

	// Existing source entries: directory ('existing'), nested skill ('nested-group/nested-existing'), and legacy card ('legacy-card.md').
	await write(path.join(destination, 'existing', 'SKILL.md'), '---\nname: existing\ndescription: Existing skill\n---\nCANONICAL\n');
	await write(path.join(destination, 'nested-group', 'nested-existing', 'SKILL.md'), '---\nname: nested-existing\ndescription: Nested canonical skill\n---\nNESTED\n');
	await write(path.join(destination, 'legacy-card.md'), '---\nname: legacy-card\n---\nLEGACY\n');
	await write(manifestPath, '{"schema_version":1,"total_skills":0,"skills":[]}');

	// Local Agent candidates across multiple folders.
	await write(path.join(claude, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\n# Alpha\n');
	await write(path.join(claude, 'alpha', 'scripts', 'run.sh'), '#!/bin/sh\necho ok\n', 0o755);
	await write(path.join(claude, 'alpha', 'assets', 'icon.bin'), Buffer.from([1, 2, 3, 250]));
	await write(path.join(claude, 'Existing', 'SKILL.md'), 'AGENT EXISTING\n');
	await write(path.join(claude, 'nested-existing', 'SKILL.md'), '---\nname: nested-existing\ndescription: Agent copy of nested skill\n---\n');
	await write(path.join(claude, 'legacy-card', 'SKILL.md'), 'AGENT LEGACY\n');
	await write(path.join(claude, 'con', 'SKILL.md'), 'RESERVED NAME\n');
	await write(path.join(claude, 'BadName', 'SKILL.md'), '---\nname: BadName\ndescription: Non-kebab name\n---\n');
	await write(path.join(claude, 'no-desc', 'SKILL.md'), '---\nname: no-desc\n---\n# Missing description\n');
	await write(path.join(claude, 'wrong-name', 'SKILL.md'), '---\nname: other-name\ndescription: Mismatched name\n---\n');
	if (process.platform !== 'win32') {
		await write(path.join(claude, 'sym-skill', 'SKILL.md'), '---\nname: sym-skill\ndescription: Symlinked leak\n---\nMAIN\n');
		const secretTarget = path.join(temporary, 'secret.txt');
		await write(secretTarget, 'secret\n');
		await fs.symlink(secretTarget, path.join(claude, 'sym-skill', 'leak.txt'));
	}

	await write(path.join(codex, 'alpha', 'SKILL.md'), 'DUPLICATE ALPHA\n');
	await write(path.join(codex, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta skill\n---\n# Beta\n');
	await write(path.join(hermes, 'jardin-shared', 'gamma', 'SKILL.md'), '---\nname: gamma\ndescription: Gamma skill\n---\n# Gamma\n');

	const folders = [
		{ label: 'Claude Code', path: claude, runtime: 'claude-code' },
		{ label: 'Claude Code Dup', path: claude, runtime: 'claude-code' },
		{ label: 'Inside Vault', path: path.join(vault, 'other'), runtime: 'custom' },
		{ label: 'Destination Self', path: destination, runtime: 'custom' },
		{ label: 'Codex', path: codex, runtime: 'codex' },
		{ label: 'Hermes', path: hermes, runtime: 'hermes' },
		{ label: 'Missing', path: path.join(temporary, 'missing') },
	];
	await write(path.join(vault, 'other', 'hidden-inside', 'SKILL.md'), 'INSIDE\n');

	const scan = await scanImportableSkills(vault, destination, folders, { manifestPath });
	assert.equal(scan.hasManifest, true);
	const byKey = new Map(scan.candidates.map((item) => [`${item.sourceLabel}:${item.name}`, item]));
	assert.equal(byKey.get('Claude Code:alpha')?.status, 'ready');
	assert.equal(byKey.get('Claude Code:alpha')?.fileCount, 3);
	assert.equal(byKey.get('Claude Code:Existing')?.status, 'conflict');
	assert.equal(byKey.get('Claude Code:nested-existing')?.status, 'conflict', 'nested canonical skills are detected as conflicts');
	assert.equal(byKey.get('Claude Code:legacy-card')?.status, 'conflict');
	assert.equal(byKey.get('Claude Code:con')?.status, 'invalid');
	assert.equal(byKey.get('Claude Code:BadName')?.status, 'invalid', 'non-kebab-case skill names are rejected before import');
	assert.equal(byKey.get('Claude Code:no-desc')?.status, 'invalid', 'SKILL.md without description is rejected before import');
	assert.equal(byKey.get('Claude Code:wrong-name')?.status, 'invalid', 'SKILL.md with mismatched frontmatter name is rejected');
	if (process.platform !== 'win32') {
		assert.equal(byKey.get('Claude Code:sym-skill')?.status, 'invalid');
	}
	assert.equal(byKey.get('Codex:alpha')?.status, 'duplicate');
	assert.equal(byKey.get('Codex:beta')?.status, 'ready');
	assert.equal(byKey.get('Hermes:gamma')?.status, 'ready');
	assert.equal(scan.candidates.some((item) => item.sourceLabel === 'Claude Code Dup'), false, 'duplicate folder paths are scanned once');
	assert.equal(scan.candidates.some((item) => item.sourceLabel === 'Inside Vault'), false, 'vault folders are excluded');

	// Import selected skills into a fresh destination inside another isolated vault.
	const freshVault = path.join(temporary, 'fresh-vault');
	await fs.mkdir(freshVault, { recursive: true });
	const freshDest = path.join(freshVault, 'skills');
	const ready = scan.candidates.filter((item) => item.status === 'ready');
	const result = await importSkillPackages(freshVault, freshDest, ready, { confineToVault: true });
	assert.deepEqual(result.imported, ['alpha', 'beta', 'gamma']);
	assert.deepEqual(result.skipped, []);
	assert.deepEqual(result.failed, []);
	assert.equal(await fs.readFile(path.join(freshDest, 'alpha', 'SKILL.md'), 'utf8'), '---\nname: alpha\ndescription: Alpha skill\n---\n# Alpha\n');
	assert.deepEqual(await fs.readFile(path.join(freshDest, 'alpha', 'assets', 'icon.bin')), Buffer.from([1, 2, 3, 250]));
	if (process.platform !== 'win32') {
		const mode = (await fs.stat(path.join(freshDest, 'alpha', 'scripts', 'run.sh'))).mode & 0o111;
		assert.notEqual(mode, 0, 'executable script mode is preserved');
	}
	// Agent folders remain untouched.
	assert.equal(await fs.readFile(path.join(claude, 'alpha', 'SKILL.md'), 'utf8'), '---\nname: alpha\ndescription: Alpha skill\n---\n# Alpha\n');

	// Re-importing or importing conflicts never overwrites canonical files.
	await write(path.join(freshDest, 'alpha', 'SKILL.md'), 'MODIFIED IN VAULT\n');
	const repeat = await importSkillPackages(freshVault, freshDest, ready, { confineToVault: true });
	assert.deepEqual(repeat.imported, []);
	assert.equal(repeat.skipped.length, 3);
	assert.equal(await fs.readFile(path.join(freshDest, 'alpha', 'SKILL.md'), 'utf8'), 'MODIFIED IN VAULT\n');

	// Vault confinement blocks destinations escaping the vault.
	await assert.rejects(
		importSkillPackages(freshVault, path.join(temporary, 'outside'), ready, { confineToVault: true }),
		/outside the vault/,
	);

	// Failure mid-package cleans up partial output without blocking healthy packages.
	const missingSourceCandidate = { ...ready[0], name: 'broken-new', sourceDir: path.join(temporary, 'missing-dir') };
	const okNew = { ...ready[1], name: 'beta-copy' };
	await write(path.join(temporary, 'beta-copy-src', 'SKILL.md'), '---\nname: beta-copy\ndescription: Beta copy skill\n---\n# Beta copy\n');
	okNew.sourceDir = path.join(temporary, 'beta-copy-src');
	const partial = await importSkillPackages(freshVault, freshDest, [missingSourceCandidate, okNew], { confineToVault: true });
	assert.deepEqual(partial.imported, ['beta-copy']);
	assert.equal(partial.failed.length, 1);
	assert.equal(partial.failed[0]?.name, 'broken-new');
	assert.equal(await fs.access(path.join(freshDest, 'broken-new')).then(() => true, () => false), false);

	// A symlinked top-level sourceDir cannot smuggle files into the canonical source.
	if (process.platform !== 'win32') {
		const realSkillDir = path.join(temporary, 'real-sym-import');
		await write(path.join(realSkillDir, 'SKILL.md'), '---\nname: sym-top\ndescription: Top symlink\n---\n');
		const linkedSourceDir = path.join(temporary, 'linked-sym-import');
		await fs.symlink(realSkillDir, linkedSourceDir, 'dir');
		const symlinkImport = await importSkillPackages(freshVault, freshDest, [{
			...ready[0],
			name: 'sym-top',
			sourceDir: linkedSourceDir,
		}], { confineToVault: true });
		assert.deepEqual(symlinkImport.imported, []);
		assert.equal(symlinkImport.failed.length, 1);
		assert.match(symlinkImport.failed[0]?.error ?? '', /symbolic link/);
	}

	console.log('Import skills checks passed: discovery, Hermes category depth, conflict/duplicate/symlink/name/frontmatter guards, non-overwriting copy, vault confinement, and partial failure isolation.');
} finally {
	await fs.rm(temporary, { recursive: true, force: true });
}

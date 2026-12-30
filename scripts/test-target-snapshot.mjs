import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'switchboard-snapshot-')), 'target-snapshot.cjs');
await esbuild.build({ entryPoints: [path.join(repo, 'src/sync/target-snapshot.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, external: ['node:*'], logLevel: 'silent' });
const { createTargetSnapshot, latestTargetSnapshot, pruneSnapshots, restoreTargetSnapshot } = await import(pathToFileURL(bundle).href);

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'switchboard-snapshot-'));
const store = path.join(root, 'snapshots');

async function writeTree(base, files) {
	for (const [name, content] of Object.entries(files)) {
		await fs.mkdir(path.dirname(path.join(base, name)), { recursive: true });
		await fs.writeFile(path.join(base, name), content);
	}
}

async function readTree(base) {
	const out = {};
	const walk = async (dir, rel) => {
		for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
			const target = path.join(rel, entry.name);
			if (entry.isDirectory()) await walk(path.join(dir, entry.name), target);
			else out[target.split(path.sep).join('/')] = await fs.readFile(path.join(dir, entry.name), 'utf8');
		}
	};
	await walk(base, '');
	return out;
}

test('create copies the tree into files/, writes a manifest and reports the file count', async () => {
	const target = path.join(root, 'targets', 'demo-skill');
	await writeTree(target, { 'SKILL.md': 'source copy', 'scripts/run.sh': 'echo hi', 'manifest.json': '{"name":"skill-own-manifest"}' });
	const { directory, files } = await createTargetSnapshot({ skill: 'demo-skill', source: target, store, fingerprint: 'legacy:aabbccdd:11223344' });
	assert.equal(files, 3);
	assert.ok(!path.basename(directory).includes(':'), 'fingerprint colons are sanitized for Windows safety');
	const copied = await readTree(path.join(directory, 'files'));
	assert.deepEqual(copied, { 'SKILL.md': 'source copy', 'scripts/run.sh': 'echo hi', 'manifest.json': '{"name":"skill-own-manifest"}' });
	const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
	assert.equal(manifest.version, 2);
	assert.equal(manifest.filesDir, 'files');
	assert.equal(manifest.skill, 'demo-skill');
	assert.equal(manifest.target, target);
	assert.ok(manifest.fingerprint.startsWith('legacy:'));
	assert.deepEqual([...manifest.files].sort(), ['SKILL.md', 'manifest.json', 'scripts/run.sh']);
	assert.ok(manifest.createdAt);
});

test('restore replaces the recorded target atomically, preserving skill manifest.json and reporting exact file count', async () => {
	const target = path.join(root, 'targets', 'restore-skill');
	await writeTree(target, { 'SKILL.md': 'before', 'manifest.json': '{"skill":true}', 'nested/notes.md': 'kept in snapshot only' });
	const { directory } = await createTargetSnapshot({ skill: 'restore-skill', source: target, store });
	await writeTree(target, { 'SKILL.md': 'after', 'extra.md': 'added later' });
	const { files } = await restoreTargetSnapshot(directory, { allowedTargets: [path.join(root, 'targets')] });
	assert.equal(files, 3);
	assert.deepEqual(await readTree(target), { 'SKILL.md': 'before', 'manifest.json': '{"skill":true}', 'nested/notes.md': 'kept in snapshot only' });
});

test('restore preserves backward compatibility with legacy v1 flat snapshots', async () => {
	const target = path.join(root, 'targets', 'legacy-skill');
	const legacyDir = path.join(store, 'legacy-skill', '2026-01-01T00-00-00-000Z');
	await writeTree(legacyDir, {
		'SKILL.md': 'legacy content',
		'manifest.json': JSON.stringify({ skill: 'legacy-skill', target, createdAt: '2026-01-01T00:00:00.000Z', files: ['SKILL.md'] }),
	});
	await writeTree(target, { 'SKILL.md': 'newer' });
	const { files } = await restoreTargetSnapshot(legacyDir, { allowedTargets: [path.join(root, 'targets')] });
	assert.equal(files, 1);
	assert.deepEqual(await readTree(target), { 'SKILL.md': 'legacy content' });
});

test('create rejects symlinks inside target and cleans up partial snapshot directory', async () => {
	if (process.platform === 'win32') return;
	const secret = path.join(root, 'secret.txt');
	await fs.writeFile(secret, 'TOP SECRET');
	const target = path.join(root, 'targets', 'symlink-skill');
	await writeTree(target, { 'SKILL.md': 'hello' });
	await fs.symlink(secret, path.join(target, 'leak.txt'));
	await assert.rejects(
		() => createTargetSnapshot({ skill: 'symlink-skill', source: target, store }),
		/symbolic link/i,
	);
	const left = await fs.readdir(path.join(store, 'symlink-skill')).catch(() => []);
	assert.equal(left.length, 0, 'failed snapshot leaves no partial directory behind');
});

test('restore rejects unsafe, relative, foreign-OS, symlink, overlapping, and out-of-scope targets', async () => {
	const vault = path.join(root, 'vault');
	const source = path.join(root, 'external-source');
	const allowed = path.join(root, 'allowed-agent');
	await fs.mkdir(vault, { recursive: true });
	await fs.mkdir(source, { recursive: true });
	await fs.mkdir(allowed, { recursive: true });

	const makeSnap = async (name, target) => {
		const dir = path.join(store, name, '2026-01-02T00-00-00-000Z-abc123');
		await writeTree(path.join(dir, 'files'), { 'SKILL.md': 'safe' });
		await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({
			version: 2,
			filesDir: 'files',
			skill: name,
			target,
			createdAt: '2026-01-02T00:00:00.000Z',
			files: ['SKILL.md'],
		}));
		return dir;
	};

	await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('rel', '.')), /not a valid local absolute path/);
	if (process.platform !== 'win32') {
		await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('win', 'C:\\Users\\alice\\.codex\\skills\\foo')), /not a valid local absolute path/);
	}
	await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('in-vault', path.join(vault, 'sub')), { vaultPath: vault }), /overlaps the vault/);
	await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('parent-vault', root), { vaultPath: vault }), /overlaps the vault/);
	await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('in-source', path.join(source, 'sub')), { sharedRoot: source }), /overlaps the canonical skill source/);
	await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('outside-allowed', path.join(root, 'other', 'foo')), { allowedTargets: [allowed] }), /outside this computer/);
	await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('root-itself', allowed), { allowedTargets: [allowed] }), /outside this computer/);

	if (process.platform !== 'win32') {
		const victim = path.join(root, 'victim');
		await writeTree(victim, { 'keep.txt': 'important' });
		const linkTarget = path.join(allowed, 'link-skill');
		await fs.symlink(victim, linkTarget);
		await assert.rejects(async () => restoreTargetSnapshot(await makeSnap('link-skill', linkTarget), { allowedTargets: [allowed] }), /symbolic link/i);
		assert.equal(await fs.readFile(path.join(victim, 'keep.txt'), 'utf8'), 'important');

		// Symlink planted inside a synced snapshot directory must also be rejected without wiping destination.
		const safeDest = path.join(allowed, 'poisoned-skill');
		await writeTree(safeDest, { 'SKILL.md': 'original' });
		const poisonedSnap = await makeSnap('poisoned-skill', safeDest);
		await fs.symlink(victim, path.join(poisonedSnap, 'files', 'evil-link'));
		await assert.rejects(() => restoreTargetSnapshot(poisonedSnap, { allowedTargets: [allowed] }), /symbolic link/i);
		assert.equal(await fs.readFile(path.join(safeDest, 'SKILL.md'), 'utf8'), 'original', 'failed restore leaves existing target intact');
	}
});

test('prune keeps only the newest snapshots per skill even when created rapidly', async () => {
	const target = path.join(root, 'targets', 'prune-skill');
	await writeTree(target, { 'SKILL.md': 'x' });
	const created = [];
	for (let i = 0; i < 7; i += 1) {
		await new Promise((resolve) => setTimeout(resolve, 15));
		const snap = await createTargetSnapshot({ skill: 'prune-skill', source: target, store, keep: 3 });
		created.push(snap.directory);
	}
	assert.equal(new Set(created).size, 7, 'rapid snapshots get distinct directories');
	const skillDirectory = path.join(store, 'prune-skill');
	const remaining = (await fs.readdir(skillDirectory)).sort();
	assert.equal(remaining.length, 3, `expected 3 snapshots, got ${remaining.length}`);
	await pruneSnapshots(store, 'prune-skill', 1);
	assert.equal((await fs.readdir(skillDirectory)).length, 1);
});

test('latestTargetSnapshot prefers the newest snapshot and resolves without a skill name', async () => {
	const oldest = path.join(store, 'latest-a', 'old');
	await fs.mkdir(oldest, { recursive: true });
	await fs.writeFile(path.join(oldest, 'manifest.json'), JSON.stringify({ skill: 'latest-a', target: path.join(root, 'targets', 'a'), createdAt: '2026-01-01T00:00:00.000Z', files: [] }));
	const target = path.join(root, 'targets', 'latest-b');
	await writeTree(target, { 'SKILL.md': 'newest' });
	const { directory } = await createTargetSnapshot({ skill: 'latest-b', source: target, store });
	const anySkill = await latestTargetSnapshot(store);
	assert.equal(anySkill.directory, directory);
	const bySkill = await latestTargetSnapshot(store, 'latest-a');
	assert.equal(bySkill.directory, oldest);
	assert.equal(await latestTargetSnapshot(store, 'missing-skill'), null);
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skill-switchboard-ui-cli-')));

function createFakeElement(tag, ownerDoc, namespace = null) {
	const el = {
		tagName: tag.toUpperCase(),
		namespace,
		ownerDocument: ownerDoc,
		parentElement: null,
		children: [],
		classes: new Set(),
		attributes: new Map(),
		dataset: {},
		listeners: new Map(),
		hidden: false,
		disabled: false,
		textContent: '',
		get className() { return [...this.classes].join(' '); },
		set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); },
		classList: {
			toggle(name, force) {
				if (force === undefined) {
					if (el.classes.has(name)) el.classes.delete(name);
					else el.classes.add(name);
				} else if (force) el.classes.add(name);
				else el.classes.delete(name);
			},
		},
		addClass(name) { for (const part of String(name).split(/\s+/).filter(Boolean)) this.classes.add(part); },
		removeClass(name) { this.classes.delete(name); },
		setText(text) { this.textContent = String(text ?? ''); },
		setAttribute(name, value) { this.attributes.set(name, String(value)); },
		getAttribute(name) { return this.attributes.get(name) ?? null; },
		addEventListener(event, fn) {
			const list = this.listeners.get(event) ?? [];
			list.push(fn);
			this.listeners.set(event, list);
		},
		appendChild(child) {
			if (child.parentElement && child.parentElement !== this) {
				child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
			}
			child.parentElement = this;
			if (!this.children.includes(child)) this.children.push(child);
			return child;
		},
		remove() {
			if (this.parentElement) {
				this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
				this.parentElement = null;
			}
		},
		empty() {
			for (const child of this.children) child.parentElement = null;
			this.children = [];
			this.textContent = '';
		},
		contains(node) {
			if (node === this) return true;
			return this.children.some((child) => child.contains(node));
		},
		focus() { ownerDoc.activeElement = this; },
		createEl(childTag, opts) {
			const child = createFakeElement(childTag, ownerDoc);
			if (typeof opts === 'string') child.addClass(opts);
			else if (opts) {
				if (opts.cls) child.addClass(opts.cls);
				if (opts.text !== undefined) child.setText(opts.text);
				if (opts.attr) for (const [k, v] of Object.entries(opts.attr)) child.setAttribute(k, v);
			}
			return this.appendChild(child);
		},
		createDiv(opts) { return this.createEl('div', opts); },
		createSpan(opts) { return this.createEl('span', opts); },
		createSvg(childTag) { return this.appendChild(createFakeElement(childTag, ownerDoc, 'http://www.w3.org/2000/svg')); },
	};
	return el;
}

function collectTexts(node, out = []) {
	if (node.textContent) out.push(node.textContent);
	for (const child of node.children ?? []) collectTexts(child, out);
	return out;
}

const obsidianStub = `
export const capturedNotices = [];
export class Notice {
	constructor(message, timeout) {
		this.message = message;
		this.timeout = timeout;
		this.buttons = [];
		this.messageEl = {
			createEl: (tag, opts = {}) => {
				const btn = { tag, ...opts, listeners: {}, addEventListener(e, fn) { this.listeners[e] = fn; } };
				this.buttons.push(btn);
				return btn;
			},
		};
		capturedNotices.push(this);
	}
}
export class ItemView {
	constructor(leaf) {
		this.leaf = leaf;
		this.contentEl = leaf.contentEl;
		this.app = leaf.app;
	}
}
export class Scope { register() { return {}; } }
export function setIcon() {}
export function getLanguage() { return 'en'; }
`;

try {
	const bundle = path.join(tempRoot, 'bundle.cjs');
	await esbuild.build({
		stdin: {
			contents: `
				export * from './src/ui/notice';
				export * from './src/ui/node-detail';
				export * from './src/ui/view';
				export * from './src/i18n';
				export * from './src/sync/automatic-scope';
				export * from './src/utils/paths';
				export * from './src/sync/source';
				export * from './src/sync/manifest';
				export * from './src/sync/package-files';
				export * from './src/sync/skill-bundle';
				export * from './src/sync/resources';
				export * from './src/sync/source-catalog';
				export { capturedNotices } from 'obsidian';
			`,
			resolveDir: repo,
		},
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outfile: bundle,
		logLevel: 'silent',
		plugins: [{
			name: 'obsidian-ui-stub',
			setup(build) {
				build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }));
				build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: obsidianStub, loader: 'js' }));
			},
		}],
	});
	const mod = await import(pathToFileURL(bundle).href);
	const en = mod.getStrings('en');
	const zh = mod.getStrings('zh-CN');

	// 1. notice.ts: problem headers, nested header dedup, plain error fallback, and clean pass suppression.
	{
		assert.deepEqual(mod.findProblemLines('[manifest] PASS\nLoaded 1 skill.\n[Codex] PASS\nClean.'), []);
		assert.deepEqual(mod.findProblemLines('Repaired 1 target\n[Codex] REPAIRED\nWrote 1 file'), []);
		assert.deepEqual(
			mod.findProblemLines('[Codex] REPAIR FAILED\n[native] FAIL\nPermission denied at /x'),
			['[Codex] REPAIR FAILED', 'Permission denied at /x'],
			'nested [native] header is skipped so the real detail line surfaces',
		);
		assert.deepEqual(
			mod.findProblemLines('[Codex] PARTIAL (some operations incomplete)\nTemporary cleanup failed'),
			['[Codex] PARTIAL (some operations incomplete)', 'Temporary cleanup failed'],
		);
		assert.deepEqual(
			mod.findProblemLines('[Codex] BLOCKED\nResources missing'),
			['[Codex] BLOCKED', 'Resources missing'],
		);

		mod.capturedNotices.length = 0;
		mod.notifyWithCopy(en, en.adapterCheckPassed, '[manifest] PASS\n[Codex] PASS');
		assert.equal(mod.capturedNotices.at(-1).timeout, 8000);
		assert.equal(mod.capturedNotices.at(-1).buttons.length, 0, 'clean pass stays compact without copy button');

		mod.notifyWithCopy(en, en.repairAllFailed(1), 'Plain error without headers');
		assert.equal(mod.capturedNotices.at(-1).timeout, 20000);
		assert.equal(mod.capturedNotices.at(-1).buttons.length, 1, 'plain error text still shows copy button');
		assert.match(mod.capturedNotices.at(-1).message, /Plain error without headers/);
	}

	// 2. node-detail.ts: retired-only summary & failed repair with passing follow-up.
	{
		const doc = { activeElement: null };
		const retiredHost = createFakeElement('div', doc);
		mod.renderTargetDetail(
			retiredHost,
			{ id: 'codex', label: 'Codex', path: '~/.codex/skills', state: 'clean' },
			undefined,
			{
				checksStale: false,
				targetCheckedAt: Date.now(),
				adapterCheck: null,
				adapterCheckRunning: false,
				targetChecks: [],
				manifestCheck: null,
				adapterRepair: { status: 'passed', exitCode: 0, output: 'ok' },
				adapterRepairRunning: false,
				lastRepairSummary: {
					manifest: { status: 'passed', exitCode: 0, output: '', snapshot: null },
					checkResult: { status: 'passed', exitCode: 0, output: '' },
					repair: { status: 'passed', exitCode: 0, output: '' },
					repairedCount: 1,
					failedCount: 0,
					aborted: false,
					details: [{
						targetId: 'codex',
						label: 'Codex',
						runtime: 'codex',
						repair: { status: 'passed', exitCode: 0, output: 'retired', native: { changedSkills: [], retiredSkills: ['old-skill'], changes: [] } },
						followUp: { status: 'passed', exitCode: 0, output: 'ok' },
					}],
				},
				index: { skills: [], errors: [], scannedAt: 1 },
			},
			en,
			async () => {},
		);
		const retiredTexts = collectTexts(retiredHost).join('\n');
		assert.match(retiredTexts, /old-skill/, 'retired-only repair names the retired skill');
		assert.match(retiredTexts, /Retire copy · old-skill/);

		const failedHost = createFakeElement('div', doc);
		mod.renderTargetDetail(
			failedHost,
			{ id: 'codex', label: 'Codex', path: '~/.codex/skills', state: 'clean' },
			undefined,
			{
				checksStale: false,
				targetCheckedAt: Date.now(),
				adapterCheck: null,
				adapterCheckRunning: false,
				targetChecks: [],
				manifestCheck: null,
				adapterRepair: { status: 'failed', exitCode: 1, output: 'cleanup failed' },
				adapterRepairRunning: false,
				lastRepairSummary: {
					manifest: { status: 'passed', exitCode: 0, output: '', snapshot: null },
					checkResult: { status: 'passed', exitCode: 0, output: '' },
					repair: { status: 'failed', exitCode: 1, output: 'cleanup failed' },
					repairedCount: 0,
					failedCount: 1,
					aborted: false,
					details: [{
						targetId: 'codex',
						label: 'Codex',
						runtime: 'codex',
						repair: { status: 'failed', exitCode: 1, output: 'cleanup failed', native: { partial: true, changedSkills: [], changes: [] } },
						followUp: { status: 'passed', exitCode: 0, output: 'ok' },
					}],
				},
				index: { skills: [], errors: [], scannedAt: 1 },
			},
			en,
			async () => {},
		);
		const failedTexts = collectTexts(failedHost).join('\n');
		assert.doesNotMatch(failedTexts, /Adapter check passed/, 'failed repair must not claim passed even if follow-up passed');
		assert.match(failedTexts, /Repair finished with 1 failed target/);
	}

	// 3. view.ts: persistent board DOM, targetsReady, sourcePath fallback, and complete revision key.
	{
		const doc = {
			activeElement: null,
			createElementNS(ns, tag) { return createFakeElement(tag, this, ns); },
		};
		const contentEl = createFakeElement('div', doc);
		const plugin = {
			app: { scope: {} },
			manifest: { id: 'skill-switchboard' },
			language: 'en',
			settings: {
				roots: [{ id: 'r1', label: 'Skills', path: 'skills', kind: 'vault', enabled: true }],
				targets: [{ id: 'blank', label: 'Blank', path: '   ', mode: 'copy', enabled: true, runtime: 'codex' }],
				syncRootId: '',
				syncManifestPath: '',
				autoDistribute: false,
			},
			index: { skills: [], errors: [], scannedAt: 1 },
			targetChecks: [],
			targetActivity: null,
			targetCheckedAt: 0,
			checksStale: false,
			adapterCheck: null,
			adapterCheckRunning: false,
			adapterRepair: null,
			adapterRepairRunning: false,
			restoreRunning: false,
			importRunning: false,
			manifestCheck: null,
		};
		const view = new mod.SkillSwitchboardView({ contentEl, app: plugin.app }, plugin);
		view.renderIndex();
		const firstBoardEl = view.distributionBoard.element;
		const firstBoardParent = firstBoardEl.parentElement;
		assert.equal(view.distributionBoard.model.sourcePath, 'skills', 'empty syncRootId falls back to first enabled root');
		const setupTexts = collectTexts(view.setupSlot).join('\n');
		assert.match(setupTexts, /Add at least one Agent target/, 'blank target path does not mark targetsReady');

		const rev1 = view.distributionBoard.model.revision;
		plugin.adapterRepair = { status: 'failed', exitCode: 1, output: 'err' };
		view.renderIndex();
		assert.equal(view.distributionBoard.element, firstBoardEl, 'renderIndex preserves board element without detaching');
		assert.equal(view.distributionBoard.element.parentElement, firstBoardParent);
		const rev2 = view.distributionBoard.model.revision;
		assert.notEqual(rev2, rev1, 'revision updates when adapterRepair status changes');

		plugin.language = 'zh-CN';
		view.renderIndex();
		assert.notEqual(view.distributionBoard.model.revision, rev2, 'revision updates when interface language changes');
	}

	// 4. i18n singular/plural & styles.css contrast/fallback checks & localized automatic scope.
	{
		assert.equal(en.resourcesComplete(1, 1), '1 package · 1 file verified');
		assert.equal(en.resourcesComplete(2, 3), '2 packages · 3 files verified');
		assert.equal(en.repairSummary(1, 1, 1), 'Repaired 1 agent · 1 skill · 1 file written; follow-up checks passed.');
		assert.equal(en.repairPartial(1, 1), '1 file written; 1 target still needs attention.');
		assert.equal(en.repairPartial(2, 2), '2 files written; 2 targets still need attention.');

		const css = await fs.readFile(path.join(repo, 'styles.css'), 'utf8');
		assert.doesNotMatch(css, /background:\s*var\(--background-modifier-error\)/, '.skill-switchboard-errors no longer uses solid red-on-red background');
		assert.match(css, /\.skill-switchboard-status\.is-warning\s*\{[^}]*color:\s*var\(--ssb-warning\);/);
		assert.match(css, /\.skill-switchboard-confirm-message\s*\{[^}]*white-space:\s*pre-line;/);
		assert.match(css, /\.skill-switchboard-import-list\s*\{[^}]*var\(--ssb-border,\s*var\(--background-modifier-border\)\)/);

		const scopeVault = path.join(tempRoot, 'scope-vault');
		const scopeTarget = path.join(tempRoot, 'scope-agent');
		await fs.mkdir(path.join(scopeVault, 'skills', 'demo'), { recursive: true });
		await fs.writeFile(path.join(scopeVault, 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo\n---\n');
		const scopeSettings = {
			roots: [{ id: 's', label: 'S', path: 'skills', kind: 'vault', enabled: true }],
			syncRootId: 's',
			syncManifestPath: '',
			targets: [{ id: 't1', label: 'Custom', path: scopeTarget, runtime: 'custom', mode: 'copy', enabled: true, includeSkills: ['demo'] }],
		};
		const scopeEn = await mod.resolveAutomaticScope(scopeVault, scopeSettings);
		const scopeZh = await mod.resolveAutomaticScope(scopeVault, scopeSettings, zh);
		assert.equal(scopeZh.key, scopeEn.key, 'localized scope details do not change the authorization hash');
		assert.match(scopeZh.details, /权威源:/);
		assert.match(scopeZh.details, /自定义（标准 SKILL\.md 目录）/);
	}

	// 5. check-runtime.mjs --json validity & tempRoot cleanup.
	{
		const fakeHome = path.join(tempRoot, 'fake-home');
		const cliVault = path.join(tempRoot, 'cli-vault');
		const cliTarget = path.join(tempRoot, 'cli-agent');
		const skillContent = '---\nname: alpha\ndescription: Alpha skill\n---\n# Alpha\n';
		await fs.mkdir(path.join(cliVault, 'skills', 'alpha'), { recursive: true });
		await fs.writeFile(path.join(cliVault, 'skills', 'alpha', 'SKILL.md'), skillContent);
		const vaultId = createHash('sha256').update(path.resolve(cliVault)).digest('hex').slice(0, 24);
		const settingsFile = path.join(fakeHome, '.skill-switchboard', 'vaults', vaultId, 'settings.json');
		await fs.mkdir(path.dirname(settingsFile), { recursive: true });
		await fs.writeFile(settingsFile, JSON.stringify({
			schemaVersion: 1,
			connections: {
				roots: [{ id: 'v', label: 'Vault', path: 'skills', kind: 'vault', enabled: true }],
				syncRootId: 'v',
				syncManifestPath: '',
				targets: [{ id: 't', label: 'Claude', path: cliTarget, runtime: 'claude-code', mode: 'copy', enabled: true }],
			},
		}));
		const cliTmp = path.join(tempRoot, 'cli-tmp');
		await fs.mkdir(cliTmp, { recursive: true });
		const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, TMPDIR: cliTmp, TEMP: cliTmp, TMP: cliTmp };

		const driftedRun = spawnSync(process.execPath, [path.join(repo, 'scripts/check-runtime.mjs'), '--vault', cliVault, '--json'], { encoding: 'utf8', env });
		assert.equal(driftedRun.status, 1, `expected exit 1 on drifted runtime, got ${driftedRun.status}: ${driftedRun.stderr}`);
		const driftedJson = JSON.parse(driftedRun.stdout);
		assert.equal(driftedJson.ok, false);
		assert.equal(driftedJson.checks.length, 1);
		assert.equal(driftedJson.checks[0].status, 'failed');
		assert.deepEqual(await fs.readdir(cliTmp), [], 'tempRoot cleaned up even on non-zero exit');

		await fs.mkdir(path.join(cliTarget, 'alpha'), { recursive: true });
		await fs.writeFile(path.join(cliTarget, 'alpha', 'SKILL.md'), skillContent);
		const cleanRun = spawnSync(process.execPath, [path.join(repo, 'scripts/check-runtime.mjs'), '--vault', cliVault, '--json'], { encoding: 'utf8', env });
		assert.equal(cleanRun.status, 0, `expected exit 0 on clean runtime, got ${cleanRun.status}: ${cleanRun.stderr}`);
		const cleanJson = JSON.parse(cleanRun.stdout);
		assert.equal(cleanJson.ok, true);
		assert.equal(cleanJson.checks[0].status, 'passed');
		assert.deepEqual(await fs.readdir(cliTmp), [], 'tempRoot cleaned up on zero exit');
	}

	// 6. P2 core regressions: paths, vault-root '.', package-files, skill-bundle, resources, source-catalog.
	{
		// $HOME word boundary
		const untouched = mod.resolveConfiguredPath('$HOMEBREW_PREFIX/skills', tempRoot);
		assert.ok(untouched.includes('$HOMEBREW_PREFIX'), '$HOME expansion must not corrupt $HOMEBREW_PREFIX');

		// Vault root '.' manifest stays inside vault and sharedPrefix is ''
		const dotVault = path.join(tempRoot, 'dot-vault');
		await fs.mkdir(path.join(dotVault, 'demo'), { recursive: true });
		await fs.writeFile(path.join(dotVault, 'demo', 'SKILL.md'), '---\nname: demo\ndescription: At vault root\n---\n');
		const dotLoc = mod.resolveSyncSource(dotVault, { roots: [{ id: 'dot', label: 'Root', path: '.', kind: 'vault', enabled: true }], syncRootId: 'dot' });
		assert.equal(dotLoc.manifestPath, path.join(path.resolve(dotVault), 'skills-manifest.json'));
		const dotInspect = await mod.inspectManifest(dotVault, dotLoc);
		assert.equal(dotInspect.status, 'passed', dotInspect.output);
		assert.equal(dotInspect.snapshot.sharedPrefix, '');

		// package-files: malformed % link, unmatched backtick, normalized package_path with trailing slash
		const cardRoot = path.join(tempRoot, 'card-root');
		await fs.mkdir(path.join(cardRoot, 'pkg'), { recursive: true });
		await fs.writeFile(path.join(cardRoot, 'pkg', 'tool.txt'), 'tool');
		await fs.writeFile(path.join(cardRoot, 'guide.md'), '# Guide\n');
		await fs.writeFile(path.join(cardRoot, '100%.md'), '# Percent\n');
		const cardPath = path.join(cardRoot, 'demo.md');
		await fs.writeFile(cardPath, '---\nname: demo\ndescription: Demo\npackage_path: ./pkg/\n---\nStray `backtick here\nSee [Guide](guide.md) and [Pct](100%.md).\n');
		const cardEntries = await mod.cardFiles(cardPath, cardRoot);
		const relPaths = cardEntries.map((f) => f.path);
		assert.ok(relPaths.includes('pkg/tool.txt'), 'package_path with ./ and trailing / normalizes cleanly');
		assert.ok(relPaths.includes('guide.md'), 'unmatched backtick on earlier line does not swallow later Markdown link');
		assert.ok(relPaths.includes('100%.md'), 'malformed percent escape in link does not throw URIError');

		// skill-bundle: case-colliding directory & case-insensitive agents/openai.yaml
		const fakeSnapshot = {
			path: '/m.json', vaultPath: '/v', sharedRoot: '/s', sharedPrefix: '', skillCount: 1,
			runtimes: ['codex'], runtimePolicies: {}, skills: [],
		};
		const dirCollisionSkill = {
			name: 'collide',
			sharedFile: 'collide/SKILL.md',
			sharedPath: path.join(tempRoot, 'c', 'SKILL.md'),
			sharedText: '---\nname: collide\ndescription: Collide\n---\n',
			adapters: { codex: true },
			files: [],
		};
		await fs.mkdir(path.join(tempRoot, 'c', 'Assets'), { recursive: true });
		await fs.mkdir(path.join(tempRoot, 'c', 'assets'), { recursive: true });
		await fs.writeFile(path.join(tempRoot, 'c', 'SKILL.md'), dirCollisionSkill.sharedText);
		await fs.writeFile(path.join(tempRoot, 'c', 'Assets', 'a.txt'), 'A');
		await fs.writeFile(path.join(tempRoot, 'c', 'assets', 'b.txt'), 'B');
		dirCollisionSkill.files = await mod.sourceTree(path.join(tempRoot, 'c'));
		if (dirCollisionSkill.files.some((f) => f.path === 'Assets/a.txt') && dirCollisionSkill.files.some((f) => f.path === 'assets/b.txt')) {
			await assert.rejects(() => mod.skillBundle(fakeSnapshot, 'codex', path.join(tempRoot, 'out'), dirCollisionSkill), /Case-colliding directory/);
		}
		const upperYamlDir = path.join(tempRoot, 'upper-yaml');
		await fs.mkdir(path.join(upperYamlDir, 'Agents'), { recursive: true });
		await fs.writeFile(path.join(upperYamlDir, 'SKILL.md'), '---\nname: upper\ndescription: Upper\n---\n');
		await fs.writeFile(path.join(upperYamlDir, 'Agents', 'OpenAI.yaml'), 'custom: true\n');
		const upperSkill = {
			name: 'upper',
			sharedFile: 'upper/SKILL.md',
			sharedPath: path.join(upperYamlDir, 'SKILL.md'),
			sharedText: '---\nname: upper\ndescription: Upper\n---\n',
			adapters: { codex: true },
			files: await mod.sourceTree(upperYamlDir),
		};
		const upperBundle = await mod.skillBundle(fakeSnapshot, 'codex', path.join(tempRoot, 'out'), upperSkill);
		assert.equal(upperBundle.files.filter((f) => f.path.toLowerCase() === 'agents/openai.yaml').length, 1, 'case-variant Agents/OpenAI.yaml is not duplicated');

		// resources.ts: symlink escape inside inventory is reported as invalid, not missing
		if (process.platform !== 'win32') {
			const resVault = path.join(tempRoot, 'res-vault');
			const resSource = path.join(resVault, 'skills');
			const resPkg = path.join(resSource, 'pkg');
			const outsideSecret = path.join(tempRoot, 'outside-secret.txt');
			await fs.mkdir(resPkg, { recursive: true });
			await fs.writeFile(outsideSecret, 'SECRET');
			await fs.writeFile(path.join(resPkg, 'SKILL.md'), '---\nname: r\ndescription: R\n---\n');
			await fs.symlink(outsideSecret, path.join(resPkg, 'escape.txt'));
			const invPath = path.join(resSource, 'pkg-manifest.json');
			await fs.writeFile(invPath, JSON.stringify({
				schema_version: 1,
				files: [
					{ path: 'SKILL.md', sha256: createHash('sha256').update('---\nname: r\ndescription: R\n---\n').digest('hex') },
					{ path: 'escape.txt', sha256: createHash('sha256').update('SECRET').digest('hex') },
				],
			}));
			const resSnapshot = {
				path: path.join(resVault, 'skills-manifest.json'),
				vaultPath: await fs.realpath(resVault),
				sharedRoot: await fs.realpath(resSource),
				sharedPrefix: 'skills/',
				skillCount: 1,
				runtimes: ['codex'],
				runtimePolicies: {},
				skills: [{
					name: 'r',
					sharedFile: 'r.md',
					sharedPath: path.join(resSource, 'r.md'),
					sharedText: '---\nname: r\ndescription: R\npackage_path: pkg\npackage_manifest: pkg-manifest.json\n---\n',
					adapters: { codex: true },
				}],
			};
			const checkedRes = await mod.checkResources(resSnapshot);
			assert.equal(checkedRes.status, 'failed');
			assert.ok(checkedRes.packages[0].issues.some((i) => i.code === 'invalid'), 'symlink escape is reported as invalid, not missing');
		}

		// source-catalog.ts: deterministic sorted order
		const catRoot = path.join(tempRoot, 'cat-root');
		for (const name of ['zeta', 'alpha', 'mu']) {
			await fs.mkdir(path.join(catRoot, name), { recursive: true });
			await fs.writeFile(path.join(catRoot, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n`);
		}
		const discovered = await mod.discoverSkills(catRoot);
		assert.deepEqual(discovered.map((s) => s.name), ['alpha', 'mu', 'zeta']);
	}

	console.log('UI, CLI, and P2 checks passed: notices, node details, persistent board view, pluralization, localized scope, check-runtime --json & cleanup, paths, vault root, cardFiles, skillBundle, resources, and deterministic discovery.');
} finally {
	await fs.rm(tempRoot, { recursive: true, force: true });
}

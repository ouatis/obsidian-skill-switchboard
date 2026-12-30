import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A minimal fake element that records the tree the way the plugin builds it. */
function fakeElement(tagName) {
	const element = {
		tagName: tagName.toUpperCase(), className: '', textContent: '', children: [], parentElement: null,
		attributes: new Map(), listeners: new Map(),
		setAttribute(name, value) { this.attributes.set(name, value); },
		addEventListener(name, callback) { this.listeners.set(name, callback); },
		addClass(name) { this.className = `${this.className} ${name}`.trim(); },
	};
	const append = (tag, options) => {
		const child = fakeElement(tag);
		const attributes = typeof options === 'string' ? { cls: options } : options ?? {};
		child.className = attributes.cls ?? '';
		child.textContent = attributes.text ?? '';
		child.parentElement = element;
		element.children.push(child);
		return child;
	};
	element.createDiv = (options) => append('div', options);
	element.createEl = (tag, options) => append(tag, options);
	element.createSpan = (options) => append('span', options);
	return element;
}

function collect(node) {
	return [node.textContent, ...node.children.flatMap(collect)].filter((text) => text);
}

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'switchboard-orphan-'));
const vault = path.join(temporary, 'vault');
const source = path.join(vault, 'skills');
const location = { sharedRoot: source, manifestPath: path.join(vault, 'skills-manifest.json'), confineToVault: true };
const store = path.join(temporary, 'snapshots');

async function write(file, bytes) {
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, bytes);
}

async function bundleOf(name) {
	const bundle = path.join(temporary, `${name}.cjs`);
	await esbuild.build({ entryPoints: [path.join(repo, 'src/sync', `${name}.ts`)], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent' });
	return import(pathToFileURL(bundle).href);
}

/** Loads one src entry on its own, so module state is never shared between callers. */
async function load(entry) {
	const bundle = path.join(temporary, `${entry.replaceAll('/', '-')}.cjs`);
	await esbuild.build({ entryPoints: [path.join(repo, 'src', `${entry}.ts`)], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent' });
	return import(pathToFileURL(bundle).href);
}

try {
	const modules = {};
	for (const name of ['manifest', 'native-check', 'native-repair', 'install-ledger', 'adapter-run']) modules[name] = await bundleOf(name);
	// target-snapshot imports install-ledger, so it needs its own isolated bundle
	// (one shared outfile would carry two copies of the ledger module state).
	const snapshotBundle = path.join(temporary, 'target-snapshot.cjs');
	await esbuild.build({ entryPoints: [path.join(repo, 'src/sync/target-snapshot.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: snapshotBundle, logLevel: 'silent' });
	modules['target-snapshot'] = await import(pathToFileURL(snapshotBundle).href);

	const inspect = () => modules.manifest.inspectManifest(vault, location);
	const checkWith = (snapshot, target, extra = {}) => modules['native-check'].checkRuntimeNative(vault, 'codex', target, snapshot, { ...extra, ledgerDirectory: store });
	const repair = (snapshot, target, extra = {}) => modules['native-repair'].repairRuntimeNative(vault, 'codex', target, snapshot, { sweepOrphans: true, ...extra, ledgerDirectory: store, snapshotDirectory: store });
	const target = path.join(temporary, 'codex');
	const goneDirectory = path.join(target, 'gone');

	await write(path.join(source, 'drawing/SKILL.md'), '---\nname: drawing\ndescription: Draw diagrams.\n---\n\n# Drawing\n\nInstructions.\n');
	await write(path.join(source, 'gone/SKILL.md'), '---\nname: gone\ndescription: About to leave.\n---\n\n# Gone\n\nInstructions.\n');
	let inspected = await inspect();
	assert.equal(inspected.status, 'passed', inspected.output);
	assert.equal(inspected.snapshot.skillCount, 2);

	// Both skills are installed and recorded in the ledger.
	const first = await repair(inspected.snapshot, target);
	assert.equal(first.status, 'passed', first.output);
	assert.equal(first.writtenFiles, 4, 'two skills, one file each');
	assert.equal(first.retiredSkills.length, 0, 'nothing is retired while both sources exist');
	const afterInstall = await checkWith(inspected.snapshot, target);
	assert.equal(afterInstall.kind, 'clean');
	assert.equal(afterInstall.orphanCandidates.length, 0, 'no orphan is reported while the skill is in the source');

	// A fresh install is current, and the ledger is the only ownership evidence.
	assert.equal((await checkWith(inspected.snapshot, target)).installs.find((item) => item.name === 'gone').state, 'current');
	const ledgerPath = path.join(store, modules['install-ledger'].LEDGER);
	const ledger = JSON.parse(await fs.readFile(ledgerPath, 'utf8'));
	assert.equal(ledger.entries.length, 2, 'each installed copy gets a ledger entry');
	assert.deepEqual(ledger.entries.map((entry) => entry.skill).sort(), ['drawing', 'gone']);

	// The source loses one skill: its copy becomes an orphan, and only that copy.
	await fs.rm(path.join(source, 'gone'), { recursive: true, force: true });
	const reduced = await inspect();
	assert.equal(reduced.status, 'passed', reduced.output);
	assert.equal(reduced.snapshot.skillCount, 1);

	// The retired copy is not drift: the target is exactly what the reduced
	// source now installs. It is reported separately as an orphan, which is the
	// whole point — a clean target can still hold a copy nobody asked for.
	const scanned = await checkWith(reduced.snapshot, target);
	assert.equal(scanned.kind, 'clean', 'the target matches the reduced source');
	assert.equal(scanned.status, 'passed', scanned.output);
	const orphans = scanned.orphanCandidates;
	assert.equal(orphans.length, 1, `one sweepable orphan, got ${JSON.stringify(scanned.orphanEntries)}`);
	assert.equal(orphans[0].skill, 'gone');
	assert.equal(path.basename(orphans[0].path), 'gone');
	assert.equal(orphans[0].reason, null, 'an untouched copy is removable');

	// Repair retires exactly that copy, and leaves the other skill alone.
	const repaired = await repair(reduced.snapshot, target);
	assert.equal(repaired.status, 'passed', repaired.output);
	assert.equal(repaired.writtenFiles, 0, 'the surviving skill already matches, so nothing is rewritten');
	assert.equal(repaired.retiredSkills.length, 1, `one retired copy, got ${JSON.stringify(repaired.retiredSkills)}`);
	assert.equal(path.basename(repaired.retiredSkills[0]), 'gone');
	await assert.rejects(fs.access(path.join(goneDirectory, 'SKILL.md')), { code: 'ENOENT' }, 'the retired copy is really gone');
	assert.equal(await fs.readFile(path.join(target, 'drawing/SKILL.md'), 'utf8'), await fs.readFile(path.join(source, 'drawing/SKILL.md'), 'utf8'), 'the live copy is untouched');

	// A retirement is reversible: the snapshot holds the tree that was removed.
	const snapshots = await modules['target-snapshot'].latestTargetSnapshot(store, 'gone');
	assert.ok(snapshots, 'a snapshot exists for the retired copy');
	assert.equal(await fs.readFile(path.join(snapshots.directory, 'files', 'SKILL.md'), 'utf8'), '---\nname: gone\ndescription: About to leave.\n---\n\n# Gone\n\nInstructions.\n');

	// The ledger drops the retired entry, so a second repair has nothing to sweep.
	const afterLedger = JSON.parse(await fs.readFile(ledgerPath, 'utf8'));
	assert.equal(afterLedger.entries.length, 1, 'the retired entry is forgotten');
	const again = await repair(reduced.snapshot, target);
	assert.equal(again.retiredSkills.length, 0, 'an already-retired copy is not reported again');

	// A directory the user wrote by hand is never retired, even without a ledger entry.
	await write(path.join(target, 'handmade/SKILL.md'), '---\nname: handmade\ndescription: Mine.\n---\n\n# Handmade\n');
	const kept = await checkWith(reduced.snapshot, target);
	assert.equal(kept.orphanCandidates.length, 0, 'an unmanaged directory is not sweepable');
	assert.equal(await fs.readFile(path.join(target, 'handmade/SKILL.md'), 'utf8'), '---\nname: handmade\ndescription: Mine.\n---\n\n# Handmade\n');

	// A copy whose source leaves but whose tree changed since install is
	// reported and kept: the source can no longer supply the original, so
	// nothing here can prove the tree is still the plugin's own work.
	await write(path.join(source, 'leaving/SKILL.md'), '---\nname: leaving\ndescription: Leaving now.\n---\n\n# Leaving\n');
	const withLeaving = await inspect();
	assert.equal(withLeaving.snapshot.skillCount, 2);
	assert.equal((await repair(withLeaving.snapshot, target)).status, 'passed');
	await fs.rm(path.join(source, 'leaving'), { recursive: true, force: true });
	await write(path.join(target, 'leaving/SKILL.md'), '---\nname: leaving\ndescription: Leaving now, locally edited.\n---\n\n# Leaving\n\nEdited.\n');
	const reduced2 = await inspect();
	const editedScan = await checkWith(reduced2.snapshot, target);
	const editedOrphan = editedScan.orphanEntries.find((entry) => entry.skill === 'leaving');
	assert.equal(editedOrphan.reason, 'edited', 'a changed copy is reported, not swept');
	const edited = await repair(reduced2.snapshot, target);
	assert.equal(edited.status, 'passed', edited.output);
	assert.equal(edited.retiredSkills.length, 0, 'an edited copy is never swept');
	assert.equal(edited.keptOrphans.length, 1, 'the kept copy is named');
	assert.equal(await fs.readFile(path.join(target, 'leaving/SKILL.md'), 'utf8'), '---\nname: leaving\ndescription: Leaving now, locally edited.\n---\n\n# Leaving\n\nEdited.\n');

	// A live skill is never retired, even when the ledger names it: this is the
	// guard that keeps a rename from taking a copy the source still installs.
	const stillLive = await checkWith(withLeaving.snapshot, target);
	assert.equal(stillLive.orphanCandidates.length, 0, 'a skill the source still installs is not an orphan');

	// The plan and the confirmation list name the copies that are about to go.
	const { getStrings } = await load('i18n');
	const { renderTargetOrphans } = await load('ui/install-plan');
	const { repairPlanDetails, orphanConfirmCount } = await load('ui/repair-plan');
	const en = getStrings('en');
	const zh = getStrings('zh-CN');
	// The UI reads a check's `native` payload, so wrap the native result the way
	// the provider does.
	const targetCheck = (result) => ({
		target: { id: 'codex', label: 'Codex', path: target, mode: 'copy', enabled: true, runtime: 'codex' },
		targetPath: target,
		result: { ...result, native: result },
		repairable: true,
	});

	// A fresh orphan in the source, so the panel and the plan have something to list.
	await write(path.join(source, 'fresh/SKILL.md'), '---\nname: fresh\ndescription: About to leave.\n---\n\n# Fresh\n');
	const withFresh = await inspect();
	assert.equal(withFresh.status, 'passed', withFresh.output);
	const installedFresh = await repair(withFresh.snapshot, target);
	assert.equal(installedFresh.retiredSkills.length, 0);
	await fs.rm(path.join(source, 'fresh'), { recursive: true, force: true });
	const reduced3 = await inspect();
	assert.equal(reduced3.status, 'passed', reduced3.output);
	const planned = await checkWith(reduced3.snapshot, target);
	assert.equal(planned.orphanCandidates.length, 1, `one sweepable copy, got ${JSON.stringify(planned.orphanEntries)}`);
	assert.equal(planned.orphanCandidates[0].skill, 'fresh');

	for (const locale of [en, zh]) {
		const container = fakeElement('div');
		renderTargetOrphans(container, targetCheck(planned), locale);
		const section = container.children[0];
		assert.equal(section.attributes.get('data-install-group'), 'orphan', 'the orphan panel is its own group');
		const texts = collect(section).join(' ');
		assert.match(texts, /fresh/, 'the copy to retire is named');
		assert.ok(texts.includes(locale.orphanRetire), 'the action is named in the panel');
		// A kept copy is still shown, but never as something about to be removed.
		const keptOnly = { ...planned, orphanCandidates: [], orphanEntries: planned.orphanEntries.map((entry) => ({ ...entry, reason: 'edited' })) };
		const keptContainer = fakeElement('div');
		renderTargetOrphans(keptContainer, targetCheck(keptOnly), locale);
		assert.equal(keptContainer.children.length, 1, 'a kept copy is reported in the panel');
		assert.ok(collect(keptContainer.children[0]).join(' ').includes(locale.orphanKept), 'a kept copy reads as kept');
		assert.ok(!collect(keptContainer.children[0]).join(' ').includes(locale.orphanRetire), 'a kept copy is not listed as something to retire');

		const plan = repairPlanDetails([targetCheck(planned)], locale);
		assert.ok(plan.includes(locale.orphanRetire), 'the confirmation list names the removal');
		assert.ok(plan.includes('fresh'));
		// The confirmation paragraph carries the count, so the user reads how many
		// copies are about to disappear without counting lines in the list.
		assert.equal(orphanConfirmCount([targetCheck(planned)]), 1);
		assert.ok(plan.includes(locale.orphanConfirm(1)), 'the paragraph says how many will be removed');
		// A kept-only scope must not claim any removal is coming.
		assert.equal(orphanConfirmCount([targetCheck(keptOnly)]), 0);
		const keptPlan = repairPlanDetails([targetCheck(keptOnly)], locale);
		assert.ok(keptPlan.includes(locale.orphanKept), 'a kept copy is reported, not counted as work');
		assert.ok(keptPlan.includes(locale.orphanReasonEdited('edited')));
		assert.ok(!keptPlan.includes(locale.orphanRetire), 'a kept copy is never listed as something to retire');
	}

	// Repair all is the only way to retire a copy. Without the install ledger
	// there is no evidence, so it retires nothing and the copy stays.
	const { createSyncProvider } = await load('sync-provider');
	const strings = getStrings('en');
	const provider = createSyncProvider(() => location);
	const retireContext = {
		provider,
		settings: { targets: [{ id: 'codex', runtime: 'codex', label: 'Codex', path: target, mode: 'copy', enabled: true }] },
		ledgerDirectory: store,
		snapshotDirectory: store,
		sweepOrphans: true,
	};
	const unrecorded = await modules['adapter-run'].runRepairAll({ ...retireContext, ledgerDirectory: undefined }, vault, strings, reduced3.snapshot);
	assert.equal(unrecorded.repairedCount, 0, unrecorded.repair.output);
	assert.ok(await fs.access(path.join(target, 'fresh/SKILL.md')).then(() => true, () => false), 'without the ledger no copy is shown to be this plugin\'s, so none is removed');

	// With it, the recorded copy goes, the edited one stays and is named, and
	// nothing that matches the source is rewritten.
	const outcome = await modules['adapter-run'].runRepairAll(retireContext, vault, strings, reduced3.snapshot);
	assert.equal(outcome.failedCount, 0, outcome.repair.output);
	assert.equal(outcome.repair.status, 'passed', outcome.repair.output);
	const swept = outcome.details[0].repair.native;
	assert.equal(swept.retiredSkills.length, 1, `Repair all retires the one copy, got ${JSON.stringify(outcome.repair.output)}`);
	assert.equal(swept.keptOrphans.length, 1, 'the edited copy from earlier is still reported as kept');
	assert.ok(swept.keptOrphans[0].includes('leaving'), 'the kept copy is the edited one');
	assert.equal(swept.writtenFiles, 0, 'retiring a copy rewrites nothing else');
	assert.equal((await repair(reduced3.snapshot, target)).retiredSkills.length, 0, 'the copy is really gone, so a repair has nothing left to retire');

	// Repair all retires such copies even when every other copy matches the
	// source: its confirmation counts them, so the run must not skip the target.
	// Automatic distribution never retires, so its run leaves the copy in place.
	await write(path.join(source, 'later/SKILL.md'), '---\nname: later\ndescription: About to leave.\n---\n\n# Later\n');
	const withLater = await inspect();
	assert.equal(withLater.status, 'passed', withLater.output);
	assert.equal((await repair(withLater.snapshot, target)).retiredSkills.length, 0);
	await fs.rm(path.join(source, 'later'), { recursive: true, force: true });
	const reduced4 = await inspect();
	assert.equal(reduced4.status, 'passed', reduced4.output);
	const laterDirectory = path.join(target, 'later');
	const present = (directory) => fs.stat(directory).then(() => true, () => false);
	const before = await modules['adapter-run'].collectTargetChecks(retireContext, vault, reduced4.snapshot);
	assert.equal(before[0].result.status, 'passed', 'every copy the source installs matches it');
	const counted = orphanConfirmCount(before);
	assert.ok(counted >= 1, 'the confirmation counts the leftover copy');
	const automatic = await modules['adapter-run'].runRepairAll({ ...retireContext, sweepOrphans: false }, vault, strings, reduced4.snapshot);
	assert.equal(automatic.repairedCount, 0, automatic.repair.output);
	assert.ok(await present(laterDirectory), 'automatic distribution never retires');
	const manual = await modules['adapter-run'].runRepairAll(retireContext, vault, strings, reduced4.snapshot);
	assert.equal(manual.failedCount, 0, manual.repair.output);
	assert.equal(manual.repairedCount, 1, `Repair all visits the target whose copies match, got ${manual.repair.output}`);
	assert.equal(manual.details[0].repair.native.retiredSkills.length, counted, 'the run retires what the confirmation counted');
	assert.equal(manual.details[0].repair.native.writtenFiles, 0, 'nothing that matched the source is rewritten');
	assert.ok(!await present(laterDirectory), 'the leftover copy is gone');
	// Two targets of one runtime keep one entry each, so Repair all retires the
	// skill from both and forgets both entries.
	const project = path.join(temporary, 'codex-project');
	await fs.mkdir(project, { recursive: true });
	const twoTargets = { ...retireContext, settings: { targets: [...retireContext.settings.targets, { id: 'project', runtime: 'codex', label: 'Codex project', path: project, mode: 'copy', enabled: true }] } };
	const entriesFor = async (skill) => JSON.parse(await fs.readFile(ledgerPath, 'utf8')).entries.filter((entry) => entry.skill === skill);
	const retiredBy = (run) => run.details.reduce((count, detail) => count + (detail.repair.native?.retiredSkills.length ?? 0), 0);
	await write(path.join(source, 'shared/SKILL.md'), '---\nname: shared\ndescription: In both targets.\n---\n\n# Shared\n');
	const withShared = await inspect();
	const installShared = await modules['adapter-run'].runRepairAll(twoTargets, vault, strings, withShared.snapshot);
	assert.equal(installShared.failedCount, 0, installShared.repair.output);
	assert.equal((await entriesFor('shared')).length, 2, 'each target keeps an entry for the copy it holds');
	await fs.rm(path.join(source, 'shared'), { recursive: true, force: true });
	const withoutShared = await inspect();
	assert.equal(orphanConfirmCount(await modules['adapter-run'].collectTargetChecks(twoTargets, vault, withoutShared.snapshot)), 2, 'the confirmation counts the copy in each target');
	const retireShared = await modules['adapter-run'].runRepairAll(twoTargets, vault, strings, withoutShared.snapshot);
	assert.equal(retireShared.failedCount, 0, retireShared.repair.output);
	assert.equal(retiredBy(retireShared), 2, `both copies are retired, got ${retireShared.repair.output}`);
	assert.ok(!await present(path.join(target, 'shared')) && !await present(path.join(project, 'shared')), 'neither target keeps the copy');
	assert.equal((await entriesFor('shared')).length, 0, 'both entries are forgotten');

	// An entry vouches for its own copy only. A byte-identical tree copied into
	// the other target by hand is the user's, so it stays.
	await write(path.join(source, 'solo/SKILL.md'), '---\nname: solo\ndescription: One target only.\n---\n\n# Solo\n');
	const withSolo = await inspect();
	assert.equal((await modules['adapter-run'].runRepairAll(retireContext, vault, strings, withSolo.snapshot)).failedCount, 0);
	await fs.cp(path.join(target, 'solo'), path.join(project, 'solo'), { recursive: true });
	await fs.rm(path.join(source, 'solo'), { recursive: true, force: true });
	const withoutSolo = await inspect();
	// Counting before the run matters: the sweep forgets the first copy's entry
	// before it reaches the second target, so a run alone would hide an entry
	// that claims both.
	assert.equal(orphanConfirmCount(await modules['adapter-run'].collectTargetChecks(twoTargets, vault, withoutSolo.snapshot)), 1, 'the confirmation counts only the copy the plugin installed');
	const retireSolo = await modules['adapter-run'].runRepairAll(twoTargets, vault, strings, withoutSolo.snapshot);
	assert.equal(retireSolo.failedCount, 0, retireSolo.repair.output);
	assert.equal(retiredBy(retireSolo), 1, `only the installed copy is retired, got ${retireSolo.repair.output}`);
	assert.ok(await present(path.join(project, 'solo/SKILL.md')), 'the hand-made copy is kept');

	// A ledger written before 0.10.0 kept one entry per skill and runtime, here
	// naming the first target. It still vouches for the copy in both targets,
	// and retiring the first copy keeps it, so the second copy goes too.
	await write(path.join(source, 'older/SKILL.md'), '---\nname: older\ndescription: Installed by 0.9.\n---\n\n# Older\n');
	const withOlder = await inspect();
	assert.equal((await modules['adapter-run'].runRepairAll(twoTargets, vault, strings, withOlder.snapshot)).failedCount, 0);
	const ledgerNow = JSON.parse(await fs.readFile(ledgerPath, 'utf8'));
	const [older] = ledgerNow.entries.filter((entry) => entry.skill === 'older');
	ledgerNow.entries = [...ledgerNow.entries.filter((entry) => entry.skill !== 'older'), { skill: 'older', runtime: 'codex', target, fingerprint: older.fingerprint, installedAt: older.installedAt }];
	await fs.writeFile(ledgerPath, JSON.stringify(ledgerNow));
	await fs.rm(path.join(source, 'older'), { recursive: true, force: true });
	const withoutOlder = await inspect();
	const retireOlder = await modules['adapter-run'].runRepairAll(twoTargets, vault, strings, withoutOlder.snapshot);
	assert.equal(retireOlder.failedCount, 0, retireOlder.repair.output);
	assert.equal(retiredBy(retireOlder), 2, `the old entry retires the copy in both targets, got ${retireOlder.repair.output}`);
	assert.ok(!await present(path.join(target, 'older')) && !await present(path.join(project, 'older')), 'no copy is stranded');

	// Entries are a few hundred bytes, so a ledger for many skills and targets
	// passes 64 KB long before it reaches the entry limit. It still reads.
	const bigStore = path.join(temporary, 'big-ledger');
	await fs.mkdir(bigStore, { recursive: true });
	const many = Array.from({ length: 400 }, (_, index) => ({ skill: `skill-${index}`, runtime: 'codex', target, copy: path.join(target, `skill-${index}`), fingerprint: 'f'.repeat(64), installedAt: new Date(0).toISOString() }));
	await fs.writeFile(path.join(bigStore, modules['install-ledger'].LEDGER), JSON.stringify({ version: 1, entries: many }, null, '\t'));
	assert.ok((await fs.stat(path.join(bigStore, modules['install-ledger'].LEDGER))).size > 65536);
	assert.equal((await modules['install-ledger'].readLedger(bigStore)).length, 400, 'a ledger past 64 KB is read, not discarded');

	// P0-2: A previously installed skill that becomes blocked (e.g. incomplete package resources)
	// stays protected and is NEVER reported or retired as an orphan.
	await write(path.join(source, 'guarded/SKILL.md'), '---\nname: guarded\ndescription: Uses a package.\npackage_path: pkg\npackage_entry: entry.txt\npackage_manifest: pkg-manifest.json\n---\n\n# Guarded\n');
	await write(path.join(source, 'pkg/entry.txt'), 'ASSET V1\n');
	const pkgHash = (await import('node:crypto')).createHash('sha256').update(await fs.readFile(path.join(source, 'pkg/entry.txt'))).digest('hex');
	await write(path.join(source, 'pkg-manifest.json'), JSON.stringify({ schema_version: 1, files: [{ path: 'entry.txt', sha256: pkgHash }] }));
	const withGuarded = await inspect();
	assert.equal(withGuarded.status, 'passed', withGuarded.output);
	assert.equal((await repair(withGuarded.snapshot, target)).status, 'passed');
	assert.ok(await present(path.join(target, 'guarded/SKILL.md')));
	// Corrupt the package resource so `guarded` becomes blocked ("existing installation left unchanged").
	await write(path.join(source, 'pkg/entry.txt'), 'CHANGED RESOURCE\n');
	const blockedInspect = await inspect();
	assert.equal(blockedInspect.status, 'passed', blockedInspect.output);
	const blockedCheck = await checkWith(blockedInspect.snapshot, target);
	assert.equal(blockedCheck.kind, 'blocked');
	assert.deepEqual(blockedCheck.blockedSkills, ['guarded']);
	assert.equal(blockedCheck.orphanCandidates.length, 0, 'a blocked in-manifest skill is never flagged as a sweepable orphan');
	assert.equal(blockedCheck.orphanEntries.some((entry) => entry.skill === 'guarded'), false, 'a blocked in-manifest skill is not listed in orphanEntries');
	const blockedRepair = await repair(blockedInspect.snapshot, target);
	assert.equal(blockedRepair.retiredSkills.length, 0, 'repair with sweepOrphans must never delete a blocked skill');
	assert.ok(await present(path.join(target, 'guarded/SKILL.md')), 'blocked skill copy remains intact on disk');
	await fs.rm(path.join(source, 'guarded'), { recursive: true, force: true });
	await fs.rm(path.join(source, 'pkg'), { recursive: true, force: true });
	await fs.rm(path.join(source, 'pkg-manifest.json'), { force: true });
	await fs.rm(path.join(target, 'guarded'), { recursive: true, force: true });

	// P1-1: Separate snapshotDirectory receives retirement snapshots while ledgerDirectory keeps ledger.
	const splitLedger = path.join(temporary, 'split-ledger');
	const splitSnaps = path.join(temporary, 'split-snaps');
	const splitTarget = path.join(temporary, 'split-target');
	await write(path.join(source, 'split-skill/SKILL.md'), '---\nname: split-skill\ndescription: Split test.\n---\n');
	const splitSnap1 = await inspect();
	assert.equal((await modules['native-repair'].repairRuntimeNative(vault, 'codex', splitTarget, splitSnap1.snapshot, { sweepOrphans: true, ledgerDirectory: splitLedger, snapshotDirectory: splitSnaps })).status, 'passed');
	await fs.rm(path.join(source, 'split-skill'), { recursive: true, force: true });
	const splitSnap2 = await inspect();
	const splitRetired = await modules['native-repair'].repairRuntimeNative(vault, 'codex', splitTarget, splitSnap2.snapshot, { sweepOrphans: true, ledgerDirectory: splitLedger, snapshotDirectory: splitSnaps });
	assert.equal(splitRetired.retiredSkills.length, 1);
	assert.ok(await modules['target-snapshot'].latestTargetSnapshot(splitSnaps, 'split-skill'), 'retirement snapshot written to snapshotDirectory');
	assert.equal(await modules['target-snapshot'].latestTargetSnapshot(splitLedger, 'split-skill'), null, 'retirement snapshot not misplaced into ledgerDirectory');

	// P1-3: Corrupt/unsupported ledger refuses overwrite, cross-OS Windows entries survive POSIX writes, and concurrent writes serialize cleanly.
	const corruptStore = path.join(temporary, 'corrupt-ledger');
	await fs.mkdir(corruptStore, { recursive: true });
	const corruptFile = path.join(corruptStore, modules['install-ledger'].LEDGER);
	await fs.writeFile(corruptFile, '{broken-json');
	await assert.rejects(() => modules['install-ledger'].recordInstall(corruptStore, {
		skill: 'alpha', runtime: 'codex', target: '/tmp/t', copy: '/tmp/t/alpha', fingerprint: 'a'.repeat(64), installedAt: new Date().toISOString(),
	}), /valid JSON/);
	assert.equal(await fs.readFile(corruptFile, 'utf8'), '{broken-json', 'damaged ledger is preserved untouched');

	const crossOsStore = path.join(temporary, 'cross-os-ledger');
	await fs.mkdir(crossOsStore, { recursive: true });
	const winEntry = { skill: 'win-skill', runtime: 'codex', target: 'C:\\Users\\Alice\\.codex\\skills', copy: 'C:\\Users\\Alice\\.codex\\skills\\win-skill', fingerprint: 'b'.repeat(64), installedAt: new Date().toISOString() };
	await fs.writeFile(path.join(crossOsStore, modules['install-ledger'].LEDGER), JSON.stringify({ version: 1, entries: [winEntry] }));
	await Promise.all([
		modules['install-ledger'].recordInstall(crossOsStore, { skill: 'mac-a', runtime: 'codex', target: '/Users/alice/.codex/skills', copy: '/Users/alice/.codex/skills/mac-a', fingerprint: 'c'.repeat(64), installedAt: new Date().toISOString() }),
		modules['install-ledger'].recordInstall(crossOsStore, { skill: 'mac-b', runtime: 'codex', target: '/Users/alice/.codex/skills', copy: '/Users/alice/.codex/skills/mac-b', fingerprint: 'd'.repeat(64), installedAt: new Date().toISOString() }),
	]);
	const afterCrossOs = await modules['install-ledger'].readLedger(crossOsStore);
	assert.deepEqual(afterCrossOs.map((entry) => entry.skill).sort(), ['mac-a', 'mac-b', 'win-skill'], 'Windows entries survive POSIX writes and concurrent writes serialize without EEXIST or loss');

	console.log('Orphan retirement passed: install records ownership, source removal retires the copy, blocked skills stay protected, split snapshot/ledger stores work, corrupt ledgers are never wiped, cross-OS entries survive, and concurrent writes serialize.');
} finally {
	assert(path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep));
	await fs.rm(temporary, { recursive: true, force: true });
}

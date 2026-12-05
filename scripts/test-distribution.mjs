import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-switchboard-deck-'));

try {
	const bundle = path.join(tempRoot, 'distribution.cjs');
	await esbuild.build({
		entryPoints: [path.join(repo, 'src/ui/distribution-state.ts')],
		bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent',
	});
	const { distributionNodes, deckPositions, repairNeeded, labelOffset, DECK_CENTER, DECK_VIEW_BOX } = await import(pathToFileURL(bundle).href);
	const target = { id: 'codex', label: 'Codex', path: '~/.codex/skills', runtime: 'codex', mode: 'wrapper', enabled: true };
	const check = { target, targetPath: '/outside/skills', repairable: true, result: { status: 'passed', output: 'ok', exitCode: 0 } };
	const nodes = (over = {}) => distributionNodes({ targets: [target], checks: [], activity: null, blocked: false, ...over });
	assert.equal(nodes()[0].state, 'unknown', 'configuration is not proof of success');
	assert.equal(nodes({ checks: [check] })[0].state, 'clean');
	assert.equal(nodes({ checks: [{ ...check, result: { status: 'failed', output: 'drift', exitCode: 1 } }] })[0].state, 'drift');
	assert.equal(nodes({ checks: [{ ...check, repairable: false }] })[0].state, 'unavailable');
	assert.equal(nodes({ checks: [{ ...check, repairable: false, result: { status: 'failed', exitCode: 1, native: { kind: 'blocked', blockedSkills: ['drawing'] } } }] })[0].state, 'blocked');
	assert.equal(nodes({ checks: [{ ...check, result: { status: 'failed', output: 'error', exitCode: 2 } }] })[0].state, 'unavailable');
	assert.equal(nodes({ checks: [{ ...check, result: { status: 'failed', output: 'error', exitCode: 1, native: { kind: 'error' } } }] })[0].state, 'unavailable');
	assert.equal(nodes({ checks: [{ ...check, repairFailed: true }] })[0].state, 'repair-failed');
	assert.equal(nodes({ blocked: true })[0].state, 'unavailable');
	assert.equal(nodes({ checks: [check], activity: { targetId: 'codex', phase: 'repairing' } })[0].state, 'repairing');
	assert.equal(nodes({ activity: { targetId: 'codex', phase: 'checking' } })[0].state, 'checking');
	assert.equal(nodes({ checks: [check], targets: [{ ...target, path: '/different' }] })[0].state, 'unknown');
	assert.equal(nodes({ checks: [check], targets: [{ ...target, runtime: 'hermes' }] })[0].state, 'unknown');
	assert.equal(nodes({ targets: [{ ...target, enabled: false }, { ...target, id: 'unsupported-link', mode: 'symlink' }] }).length, 0);
	assert.equal(nodes({ targets: [{ ...target, label: '  ' }] })[0].label, 'codex');
	const drift = { ...check, result: { status: 'failed', output: 'drift', exitCode: 1 } };
	assert.equal(repairNeeded([target], []), false, 'nothing to repair before a check');
	assert.equal(repairNeeded([target], [check]), false, 'a clean copy needs no repair');
	assert.equal(repairNeeded([target], [drift]), true);
	assert.equal(repairNeeded([target], [{ ...drift, repairable: false }]), false, 'a copy repair cannot reach does not light the button');
	assert.equal(repairNeeded([{ ...target, path: '/different' }], [drift]), false, 'an old result does not follow a moved target');
	assert.equal(repairNeeded([{ ...target, enabled: false }], [drift]), false, 'a disabled target is not repaired');
	// Every copy matches the source, but one copy's skill has left it: the repair would retire that copy.
	const leftover = { ...check, result: { status: 'passed', output: 'ok', exitCode: 0, native: { kind: 'clean', orphanCandidates: [{ skill: 'gone' }] } } };
	assert.equal(nodes({ checks: [leftover] })[0].state, 'drift', 'a copy whose skill left the source is shown as a difference');
	assert.equal(repairNeeded([target], [leftover]), true, 'a copy whose skill left the source lights the button');
	for (const count of [0, 1, 2, 5, 6, 7, 12]) {
		const points = deckPositions(count);
		assert.equal(points.length, count);
		assert.ok(points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y) && x > 0 && x < 420 && y > 0 && y < 235));
		assert.equal(new Set(points.map(({ x, y }) => `${x},${y}`)).size, count);
	}
	const [, viewTop, , viewHeight] = DECK_VIEW_BOX.split(' ').map(Number);
	for (const count of [1, 2, 3, 4, 6, 9, 12]) {
		for (const point of deckPositions(count)) {
			const baseline = point.y + labelOffset(point);
			assert.equal(baseline < point.y, point.y < DECK_CENTER.y - 3, 'labels in the upper half sit above their plate, the rest below');
			// 12px type reaches about 13 units above its baseline and 4 below it.
			assert.ok(baseline - 13 >= viewTop && baseline + 4 <= viewTop + viewHeight, `the label at (${point.x}, ${point.y}) stays inside the figure`);
		}
	}
	console.log('Distribution checks passed: unknown/clean/drift/error/repair states, changed targets, filtering, repair-button gating, dynamic layout, and label placement.');
} finally {
	await fs.rm(tempRoot, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'switchboard-package-files-'));
try {
	const bundle = path.join(temporary, 'package-files.cjs');
	await esbuild.build({
		entryPoints: [path.join(repo, 'src/sync/package-files.ts')],
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outfile: bundle,
		logLevel: 'silent',
	});
	const { mapWithConcurrency, materialize, sourceTree, digest } = await import(pathToFileURL(bundle).href);

	let active = 0;
	let maxActive = 0;
	const ordered = await mapWithConcurrency(Array.from({ length: 100 }, (_, index) => index), 4, async (value) => {
		active += 1;
		maxActive = Math.max(maxActive, active);
		await new Promise((resolve) => setTimeout(resolve, 1));
		active -= 1;
		return value * 2;
	});
	assert.equal(maxActive, 4, 'worker pool must respect the requested concurrency');
	assert.deepEqual(ordered, Array.from({ length: 100 }, (_, index) => index * 2), 'results must retain input order');
	await assert.rejects(mapWithConcurrency([1], 0, async (value) => value), /positive integer/);
	let callsBeforeFailure = 0;
	await assert.rejects(mapWithConcurrency(Array.from({ length: 100 }, (_, index) => index), 4, async (value) => {
		callsBeforeFailure += 1;
		if (value === 10) throw new Error('simulated failure');
		await new Promise((resolve) => setTimeout(resolve, 1));
		return value;
	}), /simulated failure/);
	assert.ok(callsBeforeFailure < 20, 'a failed worker pool must stop scheduling new work');
	let rejectLater;
	const laterFailure = new Promise((_, reject) => {
		rejectLater = reject;
	});
	let startedLater = false;
	await assert.rejects(mapWithConcurrency([0, 1], 2, async (value) => {
		if (value === 1) {
			startedLater = true;
			await laterFailure;
			return value;
		}
		await Promise.resolve();
		assert.ok(startedLater);
		rejectLater(new Error('later failure'));
		throw new Error('first failure');
	}), /first failure/);

	const root = path.join(temporary, 'skill');
	await fs.mkdir(root);
	const canonicalRoot = await fs.realpath(root);
	const count = 10_000;
	for (let index = 0; index < count; index += 1) {
		await fs.writeFile(path.join(canonicalRoot, `${index}.txt`), `file-${index}`);
	}
	const sources = await sourceTree(canonicalRoot);
	assert.equal(sources.length, count);
	const files = await materialize(sources);
	assert.equal(files.length, count);
	assert.equal(files[0].bytes.toString(), 'file-0');
	assert.equal(files[count - 1].bytes.toString(), `file-${count - 1}`);
	assert.equal(digest(files[count - 1].bytes), sources[count - 1].sha256);
	console.log(`Package file checks passed: bounded concurrency and ${count} file materialization.`);
} finally {
	assert(path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep));
	await fs.rm(temporary, { recursive: true, force: true });
}

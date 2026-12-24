import esbuild from 'esbuild';
import process from 'process';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { buildIdentityPlugin, resolveBuildRevision } from './scripts/build-id-plugin.mjs';

const prod = process.argv[2] === 'production';

// Production builds embed package.json's version rather than a git SHA so
// rebuilds stay byte-identical from source tarballs without .git and inside
// third-party CI workflows whose GITHUB_SHA points to another repository.
const { version: packageVersion } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const buildRevision = resolveBuildRevision({ prod, packageVersion });

const banner = `/*
Skill Switchboard — an Obsidian Agent Skills distribution plugin.
THIS IS A GENERATED FILE. Edit src/ instead.
Icon: Phosphor "plugs-connected" (regular) — MIT, (c) 2015-present Phosphor
*/
`;

const context = await esbuild.context({
	banner: {
		js: banner,
	},
	entryPoints: ['src/main.ts'],
	bundle: true,
	external: [
		'obsidian',
		'electron',
		'node:crypto',
		'node:child_process',
		'node:fs',
		'node:fs/promises',
		'node:os',
		'node:path',
		'node:timers/promises',
		'@codemirror/autocomplete',
		'@codemirror/collab',
		'@codemirror/commands',
		'@codemirror/language',
		'@codemirror/lint',
		'@codemirror/search',
		'@codemirror/state',
		'@codemirror/view',
		'@lezer/common',
		'@lezer/highlight',
		'@lezer/lr',
		...builtinModules,
	],
	format: 'cjs',
	target: 'es2021',
	plugins: [buildIdentityPlugin(buildRevision, { deterministic: prod })],
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'main.js',
	minify: prod,
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}

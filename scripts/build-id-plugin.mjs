import { execSync } from 'node:child_process';

export function resolveBuildRevision({ prod = false, packageVersion, env = process.env, readGitRevision } = {}) {
	if (prod) {
		if (typeof packageVersion !== 'string' || packageVersion.trim() === '') {
			throw new Error('Production builds require a non-empty package.json version for BUILD_ID.');
		}
		return packageVersion.trim();
	}
	const fromEnv = env.GITHUB_SHA?.slice(0, 8);
	if (fromEnv) return fromEnv;
	try {
		const read = readGitRevision ?? (() => execSync('git rev-parse --short=8 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim());
		return read() || 'local';
	} catch {
		return 'local';
	}
}

export function buildIdentityPlugin(buildRevision = 'local', options = {}) {
	const deterministic = options.deterministic ?? false;
	let buildId = '';
	let lastBuildAt = 0;

	return {
		name: 'skill-switchboard-build-identity',
		setup(build) {
			build.onStart(() => {
				// Production builds must be reproducible: the revision alone
				// identifies the source (package version in production), so a
				// rebuild from the same source tree and lockfile is byte-identical.
				// Dev watch keeps a fresh timestamp per rebuild so developers can
				// tell rebuilds apart.
				if (deterministic) {
					buildId = buildRevision;
					return;
				}
				lastBuildAt = Math.max(Date.now(), lastBuildAt + 1);
				buildId = `${buildRevision}-${new Date(lastBuildAt).toISOString()}`;
			});
			build.onResolve({ filter: /^virtual:skill-switchboard-build-info$/ }, () => ({
				path: 'build-info',
				namespace: 'skill-switchboard-build-identity',
			}));
			build.onLoad({ filter: /.*/, namespace: 'skill-switchboard-build-identity' }, () => ({
				contents: `export const BUILD_ID = ${JSON.stringify(buildId)};`,
				loader: 'js',
			}));
		},
	};
}

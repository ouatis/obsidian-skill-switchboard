import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * How the live tests reach a running Obsidian. The arguments are either
 *
 *   <obsidian-cli> <vault>   the Obsidian CLI, talking to that vault's window, or
 *   --cdp=<port>             the remote-debugging port of an Obsidian started with
 *                            --remote-debugging-port=<port>, such as a throwaway
 *                            profile that cannot reach your own vaults.
 *
 * Both give the same calls. `evaluate` runs an expression in the main window and
 * resolves to its JSON value; `send` issues one DevTools command, which is how the
 * tests produce real mouse and key events; `screenshot` saves the window as PNG.
 * Arguments after the connection ones come back as `args`.
 */
export async function connectObsidian(argv, usage) {
	const flag = argv.find((arg) => arg.startsWith('--cdp='));
	const rest = argv.filter((arg) => arg !== flag);
	if (flag) {
		const port = Number(flag.slice('--cdp='.length));
		if (!Number.isInteger(port) || port <= 0) throw new Error(usage);
		return { ...(await devtools(port)), args: rest };
	}
	const [cli, vault, ...args] = rest;
	if (!cli || !vault) throw new Error(usage);
	return { ...command(cli, vault), args };
}

const wrap = (expression) => `(async()=>JSON.stringify(await (${expression})))()`;
const parse = (text) => (text === undefined || text === '' || text === 'undefined' ? undefined : JSON.parse(text));

function command(cli, vault) {
	const run = (args) => execFileSync(cli, [`vault=${vault}`, ...args], {
		encoding: 'utf8', windowsHide: true, timeout: 25000, killSignal: 'SIGKILL', maxBuffer: 20 * 1024 * 1024,
	}).trim().replace(/^=>\s*/, '');
	return {
		evaluate: async (expression) => parse(run(['eval', `code=${wrap(expression)}`])),
		send: async (method, params = {}) => parse(run(['dev:cdp', `method=${method}`, `params=${JSON.stringify(params)}`])),
		screenshot: async (file) => {
			const result = run(['dev:screenshot', `path=${path.resolve(file)}`]);
			if (/^Error/m.test(result)) throw new Error(result);
		},
		close: () => {},
	};
}

async function devtools(port) {
	const response = await fetch(`http://127.0.0.1:${port}/json/list`);
	const targets = await response.json();
	for (const target of targets.filter((item) => item.type === 'page' && item.webSocketDebuggerUrl)) {
		const session = await open(target.webSocketDebuggerUrl);
		// The main window holds the workspace; a settings or popout window is another page.
		if (await session.evaluate('window.app?.workspace?.containerEl?.ownerDocument === document')) return session;
		session.close();
	}
	throw new Error(`No Obsidian main window answers on port ${port}.`);
}

function open(url) {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		const pending = new Map();
		let next = 0;
		const send = (method, params = {}) => new Promise((done, fail) => {
			const id = ++next;
			const timer = setTimeout(() => {
				pending.delete(id);
				fail(new Error(`${method} did not answer within 25 s`));
			}, 25000);
			pending.set(id, { done, fail, timer });
			socket.send(JSON.stringify({ id, method, params }));
		});
		socket.addEventListener('message', (event) => {
			const message = JSON.parse(String(event.data));
			const waiter = pending.get(message.id);
			if (!waiter) return;
			pending.delete(message.id);
			clearTimeout(waiter.timer);
			if (message.error) waiter.fail(new Error(`${message.error.message} (${message.error.code})`));
			else waiter.done(message.result);
		});
		socket.addEventListener('close', () => {
			for (const waiter of pending.values()) {
				clearTimeout(waiter.timer);
				waiter.fail(new Error('The DevTools connection closed.'));
			}
			pending.clear();
		});
		socket.addEventListener('error', () => reject(new Error(`Cannot reach ${url}`)), { once: true });
		socket.addEventListener('open', () => resolve({
			send,
			evaluate: async (expression) => {
				const { result, exceptionDetails } = await send('Runtime.evaluate', {
					expression: wrap(expression), awaitPromise: true, returnByValue: true, userGesture: true,
				});
				if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
				return parse(result.value);
			},
			screenshot: async (file) => {
				const { data } = await send('Page.captureScreenshot', { format: 'png' });
				await writeFile(path.resolve(file), Buffer.from(data, 'base64'));
			},
			close: () => socket.close(),
		}), { once: true });
	});
}

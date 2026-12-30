import { Notice } from 'obsidian';
import type { Strings } from '../i18n';
import { copyTextToClipboard } from '../utils/clipboard';

/**
 * Shows the result notice with an inline copy button, so the output is reachable
 * even when the switchboard view is closed or scrolled away.
 */
export function notifyWithCopy(strings: Strings, message: string, output: string): void {
	const trimmed = output.trim();
	if (!trimmed) {
		new Notice(message);
		return;
	}

	// A clean run can produce dozens of identical PASS lines. Showing them buries the
	// one thing the user needs: whether anything needs attention.
	const isCleanPass = message === strings.adapterCheckPassed || trimmed.startsWith(strings.repairAllNoDrift);
	const problems = findProblemLines(trimmed, !isCleanPass);
	if (problems.length === 0) {
		new Notice(message, 8000);
		return;
	}

	// Surface the problems inline: without them a failure notice only shows the exit code.
	const notice = new Notice(`${message}\n${summarize(problems, strings, trimmed)}`, 20000);
	const button = resolveMessageEl(notice).createEl('button', {
		text: strings.copyOutput,
		cls: 'skill-switchboard-notice-copy',
	});
	button.addEventListener('click', () => {
		void (async () => {
			const copied = await copyTextToClipboard(output);
			new Notice(copied ? strings.outputCopied : strings.copyFailed);
		})();
	});
}

const HEADER_PATTERN = /^\[([^\]]+)\]\s+([A-Z][A-Z0-9_ -]*(?:\s*\([^)]*\))?)$/;
const CLEAN_STATES = new Set(['PASS', 'REPAIRED', 'OK', 'CLEAN']);
const NESTED_PREFIXES = new Set(['native', 'distribution']);

/**
 * Extract actionable lines from structured adapter output (`[target] STATE`),
 * or fall back to leading lines when plain error text has no structured headers.
 */
export function findProblemLines(output: string, fallbackToPlain = true): string[] {
	const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const problems: string[] = [];
	let sawAnyHeader = false;
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index]!;
		const header = HEADER_PATTERN.exec(line);
		if (!header) continue;
		sawAnyHeader = true;
		const prefix = header[1]!.trim().toLowerCase();
		const state = header[2]!.trim();
		if (CLEAN_STATES.has(state)) continue;
		problems.push(line);
		// Skip immediately nested `[native]` / `[distribution]` headers so the real
		// failure detail line is surfaced rather than a duplicate header.
		let next = index + 1;
		while (next < lines.length) {
			const candidate = lines[next]!;
			const nested = HEADER_PATTERN.exec(candidate);
			if (nested) {
				if (NESTED_PREFIXES.has(nested[1]!.trim().toLowerCase())) {
					next += 1;
					continue;
				}
				break;
			}
			if (candidate.startsWith('---') && candidate.endsWith('---')) {
				next += 1;
				continue;
			}
			problems.push(candidate);
			break;
		}
		index = Math.max(index, next - 1);
		if (prefix && NESTED_PREFIXES.has(prefix) && problems.length >= 2) continue;
	}
	if (sawAnyHeader) return problems;
	return fallbackToPlain ? lines.slice(0, 6) : [];
}

function summarize(problems: string[], strings: Strings, output: string, maxLines = 6): string {
	const shown = problems.slice(0, maxLines).map((line) => `· ${line}`);
	const hidden = problems.length - shown.length;
	if (hidden > 0) {
		shown.push(`· ${strings.moreLines(hidden)}`);
	} else {
		const total = output.split(/\r?\n/).filter((line) => line.trim()).length;
		const unseen = total - problems.length;
		if (unseen > 0) shown.push(`· ${strings.moreLines(unseen)}`);
	}
	return shown.join('\n');
}

/**
 * `messageEl` is the current element, but it only exists in Obsidian 1.8.7+ while
 * this plugin still supports 1.7.2. The legacy element is read through a local type
 * because it is deprecated in the API but still required for 1.7.2–1.8.6.
 */
type NoticeElements = {
	messageEl?: HTMLElement;
	noticeEl?: HTMLElement;
};

function resolveMessageEl(notice: Notice): HTMLElement {
	const elements = notice as unknown as NoticeElements;
	const el = elements.messageEl ?? elements.noticeEl;
	if (!el) throw new Error('Notice has no message element on this Obsidian version.');
	return el;
}

const EMPTY_FRONTMATTER_BLOCK = /^\uFEFF?---[ \t]*\r?\n---[ \t]*(?:\r?\n|$)/;
const FRONTMATTER_BLOCK = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const BLOCK_SCALAR_HEADER = /^[>|](?:[+-]?\d|\d[+-]?|[+-])?(?:[ \t]+#.*)?$/;

export function splitFrontmatter(content: string): { frontmatter: string | null; body: string } {
	const empty = content.match(EMPTY_FRONTMATTER_BLOCK);
	if (empty) return { frontmatter: '', body: content.slice(empty[0].length) };
	const match = content.match(FRONTMATTER_BLOCK);
	if (!match) return { frontmatter: null, body: content.replace(/^\uFEFF/, '') };
	return { frontmatter: match[1] ?? '', body: content.slice(match[0].length) };
}

function stripInlineComment(value: string): string {
	return value.replace(/[ \t]+#.*$/, '').trim();
}

/** Scalar metadata used by shared cards; intentionally not an executable or YAML object loader. */
export function scalarFrontmatter(content: string): Record<string, string> {
	const values: Record<string, string> = {};
	const { frontmatter } = splitFrontmatter(content);
	if (!frontmatter) return values;
	const lines = frontmatter.split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]!;
		if (/^\s/.test(line) || line.trimStart().startsWith('#')) continue;
		const separator = line.indexOf(':');
		if (separator <= 0) continue;
		const key = line.slice(0, separator).trim();
		if (!key || key.startsWith('#')) continue;
		let value = line.slice(separator + 1).trim();
		if (BLOCK_SCALAR_HEADER.test(value)) {
			const folded = value.startsWith('>');
			const body: string[] = [];
			while (index + 1 < lines.length && (/^\s/.test(lines[index + 1]!) || !lines[index + 1]!.trim())) {
				body.push(lines[++index]!.trim());
			}
			value = body.join(folded ? ' ' : '\n').trim();
		} else if (value.startsWith('"')) {
			const quoted = value.match(/^"((?:[^"\\]|\\.)*)"(?:\s*(?:#.*)?)?$/);
			if (quoted) {
				try { value = JSON.parse(`"${quoted[1]!}"`) as string; } catch { value = quoted[1]!; }
			} else if (value.length >= 2 && value.endsWith('"')) {
				value = value.slice(1, -1);
			}
		} else if (value.startsWith("'")) {
			const quoted = value.match(/^'((?:[^']|'')*)'(?:\s*(?:#.*)?)?$/);
			if (quoted) value = quoted[1]!.replaceAll("''", "'");
			else if (value.length >= 2 && value.endsWith("'")) value = value.slice(1, -1).replaceAll("''", "'");
		} else {
			value = stripInlineComment(value);
		}
		values[key] = value;
	}
	return values;
}

/**
 * Clipboard helpers used by the switchboard view and the command palette.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
	const clipboard = navigator.clipboard;
	if (!clipboard?.writeText) return false;
	try {
		await clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

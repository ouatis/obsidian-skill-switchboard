import { setIcon } from 'obsidian';
import type { Strings } from '../i18n';
import { DECK_CENTER, DECK_VIEW_BOX, deckPositions, labelOffset, type DistributionNode, type DistributionState } from './distribution-state';
import { describeSvg, drawPlate, drawRoute, drawStateMark, STATE_MARKS, svgElement } from './distribution-svg';

export interface DistributionBoardModel {
	nodes: DistributionNode[];
	sourcePath: string;
	sourceUnavailable: boolean;
	/** Files the index could not read. They belong to the source, so the source carries the mark. */
	sourceWarnings: number;
	/** Changes whenever the facts behind an open details panel change; the panel is redrawn only then. */
	revision: string;
	strings: Strings;
}

/** Draws the details of one node; `null` is the canonical source. */
export type DetailRenderer = (container: HTMLElement, node: DistributionNode | null) => void;

interface NodeElements {
	group: SVGGElement;
	description: SVGTitleElement;
	label: SVGTextElement;
	mark: SVGPathElement;
	route: SVGPathElement;
	item: HTMLLIElement;
	button: HTMLButtonElement;
	name: HTMLSpanElement;
	status: HTMLSpanElement;
}

/** Target ids are slugs, so this can never collide with one. */
const SOURCE_ID = 'ssb:source';

let boardCount = 0;

/**
 * The page: the source, the agents around it, and the details of whichever node
 * the user opened. A local, event-driven figure; at rest it has no animation
 * loop or timers.
 */
export class DistributionBoard {
	readonly element: HTMLElement;
	private readonly sourcePath: HTMLButtonElement;
	private readonly sourceName: HTMLSpanElement;
	private readonly sourceFlag: HTMLSpanElement;
	private readonly stage: HTMLElement;
	private readonly targets: HTMLUListElement;
	private readonly detail: HTMLElement;
	private readonly detailTitle: HTMLElement;
	private readonly detailClose: HTMLButtonElement;
	private readonly detailBody: HTMLElement;
	private readonly renderDetail: DetailRenderer;
	private elements = new Map<string, NodeElements>();
	private sourceGroup: SVGGElement | null = null;
	private sourceLabel: SVGTextElement | null = null;
	private sourceDescription: SVGTitleElement | null = null;
	private figureDescription: SVGTitleElement | null = null;
	private svg: SVGSVGElement | null = null;
	private signature = '';
	private hovered: string | null = null;
	private focused: string | null = null;
	private selected: string | null = null;
	private renderedRevision = '';
	private model: DistributionBoardModel;

	constructor(parent: HTMLElement, model: DistributionBoardModel, renderDetail: DetailRenderer) {
		this.model = model;
		this.renderDetail = renderDetail;
		const detailId = `ssb-deck-detail-${++boardCount}`;
		this.element = parent.createDiv('ssb-deck');
		this.sourcePath = this.element.createEl('button', { cls: 'ssb-deck-source-path', attr: { type: 'button', 'aria-controls': detailId } });
		this.sourceName = this.sourcePath.createSpan('ssb-deck-source-name');
		this.sourceFlag = this.sourcePath.createSpan('ssb-deck-source-flag');
		this.sourcePath.addEventListener('click', () => this.select(SOURCE_ID));
		this.sourcePath.addEventListener('pointerenter', () => this.highlight(SOURCE_ID, 'hover'));
		this.sourcePath.addEventListener('pointerleave', () => this.highlight(null, 'hover'));
		this.sourcePath.addEventListener('focus', () => this.highlight(SOURCE_ID, 'focus'));
		this.sourcePath.addEventListener('blur', () => this.highlight(null, 'focus'));
		this.stage = this.element.createDiv('ssb-deck-stage');
		this.targets = this.element.createEl('ul', { cls: 'ssb-deck-targets' });
		this.detail = this.element.createEl('section', { cls: 'ssb-deck-detail', attr: { id: detailId, 'aria-labelledby': `${detailId}-title` } });
		this.detail.hidden = true;
		const head = this.detail.createDiv('ssb-deck-detail-head');
		this.detailTitle = head.createEl('h3', { cls: 'ssb-deck-detail-title', attr: { id: `${detailId}-title` } });
		this.detailClose = head.createEl('button', { cls: 'ssb-deck-detail-close', attr: { type: 'button' } });
		setIcon(this.detailClose, 'x');
		this.detailClose.addEventListener('click', () => this.close());
		this.detailBody = this.detail.createDiv('ssb-deck-detail-body');
		this.element.addEventListener('keydown', (event) => {
			if (event.key !== 'Escape' || !this.close()) return;
			event.preventDefault();
			event.stopPropagation();
		});
		this.update(model);
	}

	update(model: DistributionBoardModel): void {
		this.model = model;
		const strings = model.strings;
		const flag = model.sourceWarnings ? strings.sourceUnreadable(model.sourceWarnings) : '';
		this.sourceName.setText(model.sourcePath);
		this.sourceFlag.setText(flag);
		this.sourceFlag.hidden = !flag;
		this.sourcePath.setAttribute('aria-label', [`${strings.distributionSource}: ${model.sourcePath}`, model.sourceUnavailable ? strings.distributionUnavailable : '', flag].filter(Boolean).join(' · '));
		this.detailClose.setAttribute('aria-label', strings.detailClose);
		const signature = JSON.stringify(model.nodes.map((node) => node.id));
		if (signature !== this.signature || !this.svg) {
			this.signature = signature;
			this.buildFigure();
		}
		if (this.figureDescription) this.figureDescription.textContent = strings.distributionSubtitle(model.nodes.length);
		this.sourceGroup?.classList.toggle('is-unavailable', model.sourceUnavailable);
		this.sourceGroup?.classList.toggle('is-warning', !model.sourceUnavailable && model.sourceWarnings > 0);
		if (this.sourceDescription) this.sourceDescription.textContent = `${strings.distributionSource}: ${model.sourcePath}${model.sourceUnavailable ? ` · ${strings.distributionUnavailable}` : ''}${flag ? ` · ${flag}` : ''}`;
		if (this.sourceLabel) this.sourceLabel.textContent = strings.distributionSource;
		for (const node of model.nodes) {
			const elements = this.elements.get(node.id);
			if (!elements) continue;
			const state = this.stateLabel(node.state);
			elements.group.setAttribute('class', `ssb-deck-node is-${node.state}`);
			elements.description.textContent = `${node.label}: ${state}`;
			elements.group.dataset.state = node.state;
			elements.label.textContent = truncateDisplayLabel(node.label, 14);
			elements.mark.setAttribute('d', STATE_MARKS[node.state]);
			elements.route.setAttribute('class', `ssb-deck-route is-${node.state}`);
			elements.item.className = `ssb-deck-target is-${node.state}`;
			elements.button.setAttribute('aria-label', `${node.label}: ${state} · ${node.path}`);
			elements.name.setText(node.label);
			elements.status.setText(state);
		}
		this.targets.hidden = model.nodes.length === 0;
		// The details follow the facts: a node that left the board takes them with it,
		// and they are redrawn only when what they describe has changed.
		if (this.selected && this.selected !== SOURCE_ID && !model.nodes.some((node) => node.id === this.selected)) this.close();
		else if (this.selected && model.revision !== this.renderedRevision) this.showDetail();
		else this.updateDetailTitle();
		this.updateHighlight();
	}

	/** Closes the details. Returns false when nothing was open, so Escape can fall through. */
	close(): boolean {
		if (!this.selected) return false;
		const opener = this.opener(this.selected);
		const hadFocus = this.detail.contains(this.element.ownerDocument.activeElement);
		this.selected = null;
		this.renderedRevision = '';
		this.detail.hidden = true;
		this.detailBody.empty();
		this.updateHighlight();
		// Focus inside a panel that just disappeared would fall to the page; hand it
		// back to the control that opened the panel.
		if (hadFocus) opener?.focus();
		return true;
	}

	destroy(): void {
		this.element.remove();
		this.elements.clear();
		this.svg = null;
		this.figureDescription = null;
		this.sourceDescription = null;
	}

	/** A second click on the open node closes it, the way a disclosure does. */
	private select(id: string): void {
		if (this.selected === id) {
			this.close();
			return;
		}
		this.selected = id;
		this.showDetail();
	}

	private showDetail(): void {
		const id = this.selected;
		if (!id) return;
		const node = id === SOURCE_ID ? null : this.model.nodes.find((item) => item.id === id);
		if (node === undefined) return;
		this.updateDetailTitle();
		this.detailBody.empty();
		this.renderDetail(this.detailBody, node);
		this.renderedRevision = this.model.revision;
		this.detail.hidden = false;
		this.updateHighlight();
	}

	private updateDetailTitle(): void {
		if (!this.selected) return;
		const strings = this.model.strings;
		if (this.selected === SOURCE_ID) {
			this.detailTitle.setText(this.model.sourceUnavailable ? `${strings.distributionSource} · ${strings.distributionUnavailable}` : strings.distributionSource);
			return;
		}
		const node = this.model.nodes.find((item) => item.id === this.selected);
		if (node) this.detailTitle.setText(`${node.label} · ${this.stateLabel(node.state)}`);
	}

	private opener(id: string): HTMLButtonElement | null {
		return id === SOURCE_ID ? this.sourcePath : this.elements.get(id)?.button ?? null;
	}

	private buildFigure(): void {
		this.stage.empty();
		this.targets.empty();
		this.elements.clear();
		this.hovered = null;
		this.focused = null;
		const svg = svgElement(this.stage, 'svg', { viewBox: DECK_VIEW_BOX, role: 'group', class: 'ssb-deck-svg' });
		this.svg = svg;
		this.figureDescription = describeSvg(svg);
		svgElement(svg, 'path', { d: 'M 20 108 L 210 13 L 400 108 L 210 203 Z M 67 132 L 257 37 M 115 156 L 305 61 M 162 180 L 352 85 M 67 85 L 257 180 M 115 61 L 305 156 M 162 37 L 352 132', class: 'ssb-deck-grid' });
		const routes = svgElement(svg, 'g', { 'aria-hidden': 'true' });
		const positions = deckPositions(this.model.nodes.length);
		for (const [index, node] of this.model.nodes.entries()) {
			const point = positions[index];
			if (!point) continue;
			const route = drawRoute(routes, point);
			// Native HTML controls below own keyboard focus; Obsidian's focus helpers do not support SVG elements.
			const group = svgElement(svg, 'g', { transform: `translate(${point.x} ${point.y})`, role: 'img', 'data-target-id': node.id });
			const description = describeSvg(group);
			svgElement(group, 'path', { d: 'M 0 -10 L 23 1 L 0 13 L -23 1 Z', class: 'ssb-deck-footprint', 'aria-hidden': 'true' });
			const tile = svgElement(group, 'g', { class: 'ssb-deck-tile', 'aria-hidden': 'true' });
			drawPlate(tile, 23, 11, 7);
			const mark = drawStateMark(tile);
			const label = svgElement(group, 'text', { y: String(labelOffset(point)), 'text-anchor': 'middle', class: 'ssb-deck-node-label', 'aria-hidden': 'true' });
			const item = this.targets.createEl('li', { cls: 'ssb-deck-target' });
			const button = item.createEl('button', { cls: 'ssb-deck-target-button', attr: { type: 'button', 'aria-controls': this.detail.id, 'aria-expanded': 'false' } });
			button.createSpan({ cls: 'ssb-deck-dot', attr: { 'aria-hidden': 'true' } });
			const name = button.createSpan('ssb-deck-target-name');
			const status = button.createSpan('ssb-deck-target-status');
			group.addEventListener('click', () => this.select(node.id));
			group.addEventListener('pointerenter', () => this.highlight(node.id, 'hover'));
			group.addEventListener('pointerleave', () => this.highlight(null, 'hover'));
			button.addEventListener('click', () => this.select(node.id));
			button.addEventListener('focus', () => this.highlight(node.id, 'focus'));
			button.addEventListener('blur', () => this.highlight(null, 'focus'));
			item.addEventListener('pointerenter', () => this.highlight(node.id, 'hover'));
			item.addEventListener('pointerleave', () => this.highlight(null, 'hover'));
			this.elements.set(node.id, { group, description, label, mark, route, item, button, name, status });
		}
		const source = svgElement(svg, 'g', { transform: `translate(${DECK_CENTER.x} ${DECK_CENTER.y})`, class: 'ssb-deck-source', role: 'img' });
		this.sourceGroup = source;
		this.sourceDescription = describeSvg(source);
		const stack = svgElement(source, 'g', { class: 'ssb-deck-tile', 'aria-hidden': 'true' });
		for (const y of [9, 4, -1]) drawPlate(svgElement(stack, 'g', { transform: `translate(0 ${y})` }), 31, 15, 5);
		svgElement(stack, 'path', { d: 'M -8 -3 L 4 -9 M -3 0 L 9 -6', class: 'ssb-deck-source-mark' });
		this.sourceLabel = svgElement(source, 'text', { y: '44', 'text-anchor': 'middle', class: 'ssb-deck-node-label', 'aria-hidden': 'true' });
		source.addEventListener('click', () => this.select(SOURCE_ID));
		source.addEventListener('pointerenter', () => this.highlight(SOURCE_ID, 'hover'));
		source.addEventListener('pointerleave', () => this.highlight(null, 'hover'));
	}

	private highlight(id: string | null, mode: 'hover' | 'focus'): void {
		if (mode === 'hover') this.hovered = id;
		else this.focused = id;
		this.updateHighlight();
	}

	/** Pointer and focus light a node up; the open node stays lit until it is closed. */
	private updateHighlight(): void {
		const lit = this.focused ?? this.hovered;
		for (const [id, elements] of this.elements) {
			const chosen = id === this.selected;
			elements.group.classList.toggle('is-highlighted', id === lit || chosen);
			elements.group.classList.toggle('is-selected', chosen);
			elements.route.classList.toggle('is-highlighted', id === lit || chosen);
			elements.item.classList.toggle('is-highlighted', id === lit);
			elements.item.classList.toggle('is-selected', chosen);
			elements.button.setAttribute('aria-expanded', String(chosen));
		}
		const sourceChosen = this.selected === SOURCE_ID;
		this.sourceGroup?.classList.toggle('is-highlighted', lit === SOURCE_ID || sourceChosen);
		this.sourceGroup?.classList.toggle('is-selected', sourceChosen);
		this.sourcePath.classList.toggle('is-selected', sourceChosen);
		this.sourcePath.setAttribute('aria-expanded', String(sourceChosen));
	}

	private stateLabel(state: DistributionState): string {
		const strings = this.model.strings;
		return {
			unknown: strings.distributionUnknown,
			checking: strings.distributionChecking,
			repairing: strings.distributionRepairing,
			clean: strings.distributionClean,
			drift: strings.distributionDrift,
			blocked: strings.distributionBlocked,
			unavailable: strings.distributionUnavailable,
			'repair-failed': strings.distributionRepairFailed,
		}[state];
	}
}

/** Clamp labels by visual display width (wide CJK/fullwidth glyphs count as 2) so side nodes stay within the SVG box. */
function truncateDisplayLabel(label: string, maxUnits: number): string {
	let units = 0;
	let out = '';
	for (const char of label) {
		const code = char.codePointAt(0) ?? 0;
		const width = (code >= 0x1100 && (
			code <= 0x115f || code === 0x2329 || code === 0x232a
			|| (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
			|| (code >= 0xac00 && code <= 0xd7a3)
			|| (code >= 0xf900 && code <= 0xfaff)
			|| (code >= 0xfe10 && code <= 0xfe6f)
			|| (code >= 0xff00 && code <= 0xff60)
			|| (code >= 0xffe0 && code <= 0xffe6)
			|| code >= 0x20000
		)) ? 2 : 1;
		if (units + width > maxUnits) return `${out.trimEnd()}…`;
		units += width;
		out += char;
	}
	return label;
}

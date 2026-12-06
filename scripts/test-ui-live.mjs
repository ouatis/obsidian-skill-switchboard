import assert from 'node:assert/strict';
import { connectObsidian } from './live-obsidian.mjs';

// Drives the switchboard page in a running Obsidian with real pointer and key
// events. It needs an open switchboard view with at least one agent target, and
// writes nothing to disk: width, theme, the borrowed language and the clipboard
// are put back at the end, and the settings must come out unchanged.
const usage = 'Usage: node scripts/test-ui-live.mjs <obsidian-cli> <vault>  |  node scripts/test-ui-live.mjs --cdp=<port>';
const obsidian = await connectObsidian(process.argv.slice(2), usage);
const { evaluate } = obsidian;
const inView = (body) => evaluate(`(()=>{const p=app.plugins.plugins["skill-switchboard"],v=app.workspace.getLeavesOfType("skill-switchboard-view")[0].view,w=v.contentEl.win;${body}})()`);
const pause = (ms) => evaluate(`new Promise(resolve=>setTimeout(()=>resolve(true),${ms}))`);
// Checks also run on their own; wait for one in flight so a click does not land on a disabled button.
const idle = () => evaluate(`(async()=>{const p=app.plugins.plugins["skill-switchboard"];for(let n=0;n<600&&(p.adapterCheckRunning||p.adapterRepairRunning);n++)await new Promise(r=>setTimeout(r,50));return !p.adapterCheckRunning&&!p.adapterRepairRunning;})()`);
const centre = (selector) => inView(`const e=v.contentEl.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};`);
const mouse = (type, point, extra = {}) => obsidian.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, ...extra });
async function click(selector) {
	const point = await centre(selector);
	await mouse('mouseMoved', point);
	await mouse('mousePressed', point, { button: 'left', clickCount: 1 });
	await mouse('mouseReleased', point, { button: 'left', clickCount: 1 });
	await pause(80);
}
const KEYS = {
	Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
	Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
	Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
};
async function press(name) {
	const { text, ...key } = KEYS[name];
	await obsidian.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, ...(text ? { text } : {}) });
	await obsidian.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
	await pause(80);
}
const panel = () => inView(`
	const d=v.contentEl.querySelector('.ssb-deck-detail');
	return {open:!d.hidden,title:d.querySelector('.ssb-deck-detail-title').textContent,
		expanded:Array.from(v.contentEl.querySelectorAll('[aria-controls="'+d.id+'"]')).filter(b=>b.getAttribute('aria-expanded')==='true').length,
		selected:v.contentEl.querySelectorAll('.ssb-deck-node.is-selected,.ssb-deck-source.is-selected').length,
		focus:w.document.activeElement?.getAttribute('class')??''};
`);

const baseline = await inView(`
	return {width:v.contentEl.style.width,settings:JSON.stringify(p.settings),language:p.language,
		themeLight:w.document.body.classList.contains('theme-light'),themeDark:w.document.body.classList.contains('theme-dark'),
		scrollTop:v.contentEl.scrollTop,targets:v.contentEl.querySelectorAll('.ssb-deck-target-button').length};
`);
try {
	assert.ok(baseline.targets > 0, 'this live test expects at least one agent target on the board');
	assert.ok(await idle(), 'a check was still running after 30 s');

	const accessibleMap = await inView(`
		const labelled=Array.from(v.contentEl.querySelectorAll('.ssb-deck-svg,[data-target-id],.ssb-deck-source'));
		return {htmlTooltipHooks:v.contentEl.querySelectorAll('svg[aria-label],svg [aria-label]').length,
			ids:labelled.map(e=>e.getAttribute('aria-labelledby')),
			names:labelled.map(e=>w.document.getElementById(e.getAttribute('aria-labelledby'))?.textContent)};
	`);
	assert.equal(accessibleMap.htmlTooltipHooks, 0, 'SVG must not enter Obsidian HTML-only tooltips');
	assert.ok(accessibleMap.names.every((name) => typeof name === 'string' && name.length > 0));
	assert.equal(new Set(accessibleMap.ids).size, accessibleMap.ids.length);

	// Real mouse moves exercise the delegated tooltip handler; synthetic PointerEvents are suppressed by Obsidian.
	await inView(`
		v.tooltipRegressionErrors=[];v.tooltipRegressionMoves=0;
		v.tooltipRegressionHandler=e=>v.tooltipRegressionErrors.push(e.message);
		v.tooltipRegressionMoveHandler=()=>v.tooltipRegressionMoves++;
		w.addEventListener('error',v.tooltipRegressionHandler);
		v.contentEl.addEventListener('pointermove',v.tooltipRegressionMoveHandler);return true;
	`);
	try {
		for (const selector of ['.ssb-deck-node', '.ssb-deck-source', '.ssb-deck-target-button', '.ssb-deck-source-path']) {
			const point = await centre(selector);
			const beforeMoves = await inView('return v.tooltipRegressionMoves;');
			for (const offset of [-2, 2]) await mouse('mouseMoved', { x: point.x + offset, y: point.y });
			await pause(800);
			assert.ok(await inView('return v.tooltipRegressionMoves;') > beforeMoves, `${selector}: hover must reach this view`);
		}
		assert.deepEqual(await inView('return v.tooltipRegressionErrors;'), [], 'map hover and native button tooltips must not throw');
	} finally {
		await inView(`
			w.removeEventListener('error',v.tooltipRegressionHandler);
			v.contentEl.removeEventListener('pointermove',v.tooltipRegressionMoveHandler);
			delete v.tooltipRegressionHandler;delete v.tooltipRegressionErrors;
			delete v.tooltipRegressionMoveHandler;delete v.tooltipRegressionMoves;return true;
		`);
	}

	const family = await inView(`
		const root=w.getComputedStyle(v.contentEl),deck=w.getComputedStyle(v.contentEl.querySelector('.ssb-deck'));
		const control=w.getComputedStyle(v.contentEl.querySelector('.skill-switchboard-actions button'));
		return {panel:deck.borderTopLeftRadius,control:control.borderTopLeftRadius,
			motion:root.getPropertyValue('--ssb-motion').trim(),font:root.fontFamily,
			hostFont:root.getPropertyValue('--font-interface').trim()};
	`);
	assert.equal(family.panel, '12px');
	assert.equal(family.control, '8px');
	assert.ok(['160ms', '0ms'].includes(family.motion), 'motion follows the user preference');
	assert.ok(family.hostFont && family.font, 'keep the host interface font');

	// The page is the board and its toolbar; Repair all is there only when a check found something to change.
	const toolbar = await inView(`
		const needs=p.targetChecks.some(c=>c.repairable&&(c.result.status==='failed'||(c.result.native?.kind!=='error'&&(c.result.native?.orphanCandidates?.length??0)>0)));
		return {needs,repair:Boolean(v.contentEl.querySelector('.skill-switchboard-main-actions .mod-cta')),
			quiet:Array.from(v.contentEl.querySelectorAll('.skill-switchboard-utility-actions button')).map(b=>b.getAttribute('aria-label')),
			headings:v.contentEl.querySelectorAll('h1,h2').length,
			auto:Boolean(v.contentEl.querySelector('.skill-switchboard-auto')),autoDistribute:p.settings.autoDistribute};
	`);
	assert.equal(toolbar.repair, toolbar.needs, 'Repair all shows exactly when a check found something it would change');
	assert.equal(toolbar.quiet.length, 2, 'refresh and settings are the only other controls');
	assert.equal(toolbar.headings, 0, 'the board is the page and needs no title');
	assert.equal(toolbar.auto, toolbar.autoDistribute, 'the automatic-distribution mark follows the setting');

	const checkedBefore = await inView('return p.targetCheckedAt;');
	await click('.skill-switchboard-utility-actions button');
	assert.ok(await idle(), 'Refresh and check did not finish within 30 s');
	const refreshed = await inView(`return {at:p.targetCheckedAt,label:v.contentEl.querySelector('.skill-switchboard-utility-actions button').getAttribute('aria-label')};`);
	assert.ok(refreshed.at > checkedBefore, 'a click on Refresh and check runs a check');
	assert.ok(refreshed.label.startsWith(baseline.language === 'zh-CN' ? '刷新并检查' : 'Refresh and check'));
	assert.match(refreshed.label, /\d{1,2}:\d{2}/, 'the refresh button says when the last check ran');

	// Details open on a click and close on a second click, from the figure or the list.
	const first = await inView(`const b=v.contentEl.querySelector('.ssb-deck-target-button');return {name:b.querySelector('.ssb-deck-target-name').textContent,status:b.querySelector('.ssb-deck-target-status').textContent};`);
	let state = await panel();
	assert.equal(state.open, false, 'details stay closed until something is clicked');
	await click('.ssb-deck-node .ssb-deck-tile');
	state = await panel();
	assert.equal(state.open, true, 'a click on an agent in the figure opens its details');
	assert.equal(state.title, `${first.name} · ${first.status}`);
	assert.equal(state.selected, 1);
	assert.equal(state.expanded, 1, 'the matching list button reports the open panel');
	await click('.ssb-deck-node .ssb-deck-tile');
	state = await panel();
	assert.equal(state.open, false, 'a second click closes them');
	assert.equal(state.selected + state.expanded, 0);

	await inView(`v.contentEl.querySelector('.ssb-deck-target-button').focus();return true;`);
	await press('Enter');
	state = await panel();
	assert.equal(state.open, true, 'Enter on an agent in the list opens its details');
	await press('Escape');
	state = await panel();
	assert.equal(state.open, false, 'Esc closes them');
	assert.match(state.focus, /ssb-deck-target-button/, 'focus stays on the agent');
	await press('Space');
	state = await panel();
	assert.equal(state.open, true, 'Space opens them as well');
	await inView(`v.contentEl.querySelector('.ssb-deck-detail-close').focus();return true;`);
	await press('Escape');
	state = await panel();
	assert.equal(state.open, false);
	assert.match(state.focus, /ssb-deck-target-button/, 'closing from inside the panel hands focus back to the agent that opened it');

	const sourceLabel = await inView(`return v.contentEl.querySelector('.ssb-deck-source .ssb-deck-node-label').textContent;`);
	await click('.ssb-deck-source-path');
	state = await panel();
	assert.equal(state.open, true, 'the source path opens the source details');
	assert.ok(state.title.startsWith(sourceLabel), `source details are titled ${sourceLabel}`);
	await click('.ssb-deck-source .ssb-deck-tile');
	state = await panel();
	assert.equal(state.open, false, 'a click on the source in the figure closes the same panel');

	// Only an agent whose check did not pass shows its check output, so the first agent borrows a
	// failed result in memory (nothing is written) and the copy button must copy exactly what it shows.
	const borrowed = 'live test: borrowed check output\nsecond line';
	await inView(`
		const clipboard=w.navigator.clipboard;v.copyRegressionCalls=[];
		v.copyRegressionWriteText=Object.getOwnPropertyDescriptor(clipboard,'writeText')||null;
		clipboard.writeText=async text=>{v.copyRegressionCalls.push(text);};
		const name=v.contentEl.querySelector('.ssb-deck-target-button .ssb-deck-target-name').textContent;
		v.copyRegressionChecks=p.targetChecks;
		p.targetChecks=p.targetChecks.map(c=>c.target.label===name?{...c,result:{...c.result,status:'failed',output:${JSON.stringify(borrowed)}}}:c);
		v.copyRegressionBorrowed=p.targetChecks;v.renderIndex();return true;
	`);
	try {
		await click('.ssb-deck-target-button');
		const shown = await inView(`
			const button=v.contentEl.querySelector('.ssb-deck-detail .skill-switchboard-copy-button');
			if(!button)return null;button.closest('details').open=true;
			return button.parentElement.querySelector('.skill-switchboard-check-output').textContent;
		`);
		assert.equal(shown, borrowed, 'an agent whose check did not pass shows its check output in its details');
		await click('.ssb-deck-detail .skill-switchboard-copy-button');
		assert.deepEqual(await inView('return v.copyRegressionCalls;'), [borrowed], 'the copy button copies the output the panel shows');
	} finally {
		await inView(`
			const clipboard=w.navigator.clipboard;
			if(v.copyRegressionWriteText)Object.defineProperty(clipboard,'writeText',v.copyRegressionWriteText);else delete clipboard.writeText;
			// A check that finished meanwhile replaced the borrowed list; keep its newer result.
			if(p.targetChecks===v.copyRegressionBorrowed)p.targetChecks=v.copyRegressionChecks;
			delete v.copyRegressionCalls;delete v.copyRegressionWriteText;delete v.copyRegressionChecks;delete v.copyRegressionBorrowed;
			v.distributionBoard?.close();v.renderIndex();return true;
		`);
	}

	const focus = await inView(`
		const button=v.contentEl.querySelector('.ssb-deck-target-button');button.focus();
		return {native:button.ownerDocument.activeElement===button,highlighted:v.contentEl.querySelectorAll('.ssb-deck-node.is-highlighted').length,svgStops:v.contentEl.querySelectorAll('svg [tabindex]').length};
	`);
	assert.equal(focus.native, true);
	assert.equal(focus.highlighted, 1, 'focus on a list button lights up its node in the figure');
	assert.equal(focus.svgStops, 0, 'do not hand SVG focus to Obsidian HTMLElement-only helpers');
	await inView('w.document.activeElement?.blur();return true;');

	for (const theme of ['theme-light', 'theme-dark']) {
		const contrast = await inView(`
			w.document.body.classList.remove('theme-light','theme-dark');w.document.body.classList.add(${JSON.stringify(theme)});
			const canvas=w.document.createElement('canvas'),ctx=canvas.getContext('2d');
			const luminance=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);const rgb=Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(n=>{const c=n/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;});return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];};
			const ratio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
			const deck=v.contentEl.querySelector('.ssb-deck'),c=w.getComputedStyle(deck),background=c.backgroundColor;
			return {text:ratio(c.color,background),success:ratio(c.getPropertyValue('--ssb-success'),background),warning:ratio(c.getPropertyValue('--ssb-warning'),background),error:ratio(c.getPropertyValue('--ssb-error'),background)};
		`);
		for (const [role, ratio] of Object.entries(contrast)) assert.ok(ratio >= 4.5, `${theme}/${role}: contrast ${ratio}`);
	}
	await inView(`w.document.body.classList.toggle('theme-light',${baseline.themeLight});w.document.body.classList.toggle('theme-dark',${baseline.themeDark});return true;`);

	// Test the actual button, including Obsidian's separate settings window.
	await inView(`v.contentEl.querySelector('.skill-switchboard-utility-actions button[aria-label="'+(p.language==='zh-CN'?'设置':'Settings')+'"]').click();return true;`);
	const navigation = await evaluate(`({selected:app.setting.activeTab?.id,open:app.setting.isOpen,visible:app.setting.modalEl.isConnected&&app.setting.modalEl.getBoundingClientRect().width>0})`);
	assert.equal(navigation.selected, 'skill-switchboard');
	assert.equal(navigation.open, true);
	assert.equal(navigation.visible, true);
	const settingsEditors = await evaluate(`new Promise(resolve=>setTimeout(()=>{
		const p=app.plugins.plugins['skill-switchboard'],el=app.setting.activeTab.containerEl;
		resolve({names:Array.from(el.querySelectorAll('.setting-item-name')).map(e=>e.textContent),
			packages:p.index.skills.map(s=>s.frontmatter.package_id).filter(Boolean),
			overflow:el.scrollWidth-el.clientWidth,
			registryVisible:el.textContent.includes(p.packageRegistryPath),
			registryUsed:p.index.skills.some(s=>s.frontmatter.package_id)||Boolean(p.localPackagePathsError)||Object.keys(p.localPackagePaths).length>0});
	},300))`);
	assert.ok(settingsEditors.names.includes(baseline.language === 'zh-CN' ? '唯一来源' : 'Canonical source'), 'distribution-source editor must be visible');
	// The external-package section stays out of the way until a skill or this machine uses a package.
	assert.equal(settingsEditors.registryVisible, settingsEditors.registryUsed, 'the machine-local registry location shows exactly when external packages are in use');
	assert.ok(settingsEditors.overflow <= 1, 'dynamic settings must fit the actual settings window');
	for (const id of settingsEditors.packages) assert.ok(settingsEditors.names.includes(id), `external package editor missing: ${id}`);
	await evaluate(`(app.setting.close(),true)`);

	// Scrolled under the toolbar: it stays flush with the top of the view, and a hairline marks its edge.
	const scrolled = await inView(`return (async()=>{
		const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
		v.distributionBoard?.close();v.contentEl.querySelector('.ssb-deck-target-button').click();await frame();
		const h=v.contentEl.querySelector('.skill-switchboard-header');
		const rest=getComputedStyle(h).boxShadow;
		v.contentEl.scrollTop=240;await frame();
		const out={scrolled:v.contentEl.scrollTop,gap:Math.round(h.getBoundingClientRect().top-v.contentEl.getBoundingClientRect().top),edge:getComputedStyle(h).boxShadow,rest,timeline:CSS.supports('animation-timeline: scroll()')};
		v.contentEl.scrollTop=0;v.distributionBoard?.close();await frame();
		return out;
	})();`);
	assert.ok(scrolled.scrolled > 0, 'the open details make the page scroll');
	assert.equal(scrolled.gap, 0, 'the toolbar stays flush with the top of the view, so nothing scrolls past above it');
	if (scrolled.timeline) {
		assert.match(scrolled.rest, /rgba\(0, 0, 0, 0\)|^none$/, `at rest the toolbar has no edge: ${scrolled.rest}`);
		assert.doesNotMatch(scrolled.edge, /rgba\(0, 0, 0, 0\)|^none$/, `scrolled, a hairline marks the toolbar edge: ${scrolled.edge}`);
	}

	// Both languages at every width, with the details closed and open.
	for (const language of ['en', 'zh-CN']) {
		await inView(`Object.defineProperty(p,'language',{get:()=>${JSON.stringify(language)},configurable:true});v.distributionBoard?.close();v.renderIndex();return true;`);
		const words = await inView(`const b=v.contentEl.querySelectorAll('.skill-switchboard-utility-actions button');return {refresh:b[0].getAttribute('aria-label'),settings:b[1].getAttribute('aria-label')};`);
		assert.ok(words.refresh.startsWith(language === 'en' ? 'Refresh and check' : '刷新并检查'), `${language}: ${words.refresh}`);
		assert.equal(words.settings, language === 'en' ? 'Settings' : '设置');
		for (const open of [false, true]) {
			if (open) await inView(`v.contentEl.querySelector('.ssb-deck-target-button').click();return true;`);
			for (const width of ['100%', '960px', '560px', '390px', '320px']) {
				await inView(`v.contentEl.style.width=${JSON.stringify(width)};return true;`);
				const layout = await inView(`
					const r=v.contentEl.getBoundingClientRect();
					const items=Array.from(v.contentEl.querySelectorAll('.ssb-deck-target')).map(e=>e.getBoundingClientRect());
					let overlaps=0;
					for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){const a=items[i],b=items[j];if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)overlaps++;}
					return {overflow:v.contentEl.scrollWidth-v.contentEl.clientWidth,overlaps,
						open:!v.contentEl.querySelector('.ssb-deck-detail').hidden,
						outside:Array.from(v.contentEl.querySelectorAll('button,.ssb-deck-target,.ssb-deck-detail,.ssb-deck-svg,.skill-switchboard-header')).filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&(b.left<r.left-1||b.right>r.right+1);}).map(e=>e.getAttribute('class')),
						svgWidth:v.contentEl.querySelector('.ssb-deck-svg').getBoundingClientRect().width};
				`);
				const where = `${language}/${width}/${open ? 'details open' : 'details closed'}`;
				assert.equal(layout.open, open, where);
				assert.ok(layout.overflow <= 1, `${where}: horizontal overflow ${layout.overflow}`);
				assert.deepEqual(layout.outside, [], `${where}: controls outside the page`);
				assert.equal(layout.overlaps, 0, `${where}: agents in the list overlap`);
				assert.ok(layout.svgWidth > 0, where);
			}
		}
		await inView(`v.distributionBoard?.close();v.contentEl.style.width=${JSON.stringify(baseline.width)};return true;`);
	}
	console.log('Live UI checks passed: tooltip-safe accessible SVG, native hover, family styling, a toolbar that shows Repair all only when needed and stays flush with the top when the page scrolls, Refresh and check, details opened and closed by click, Enter, Space and Esc with focus handed back, copied check output, keyboard focus on the figure, light/dark status contrast, settings navigation, and both languages at five widths with the details open and closed.');
} finally {
	try {
		await inView(`
			v.distributionBoard?.close();delete p.language;
			v.contentEl.style.width=${JSON.stringify(baseline.width)};
			w.document.body.classList.toggle('theme-light',${baseline.themeLight});w.document.body.classList.toggle('theme-dark',${baseline.themeDark});
			v.renderIndex();v.contentEl.scrollTop=${baseline.scrollTop};return true;
		`);
		assert.equal(await inView(`return JSON.stringify(p.settings);`), baseline.settings, 'live verification must preserve settings');
	} finally {
		obsidian.close();
	}
}

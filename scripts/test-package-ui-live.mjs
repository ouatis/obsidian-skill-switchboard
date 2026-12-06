import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { connectObsidian } from './live-obsidian.mjs';

// Load through Obsidian's real module loader, but give it an isolated app/vault.
// No file, setting, plugin installation or Agent target in the real vault is changed.
const usage = 'Usage: node scripts/test-package-ui-live.mjs <obsidian-cli> <host-vault> [screenshot-path]  |  node scripts/test-package-ui-live.mjs --cdp=<port> [screenshot-path]';
const obsidian = await connectObsidian(process.argv.slice(2), usage);
const { evaluate } = obsidian;
const [screenshot] = obsidian.args;
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'switchboard-ui-packages-'));
const key = `__switchboardPackageTest${Date.now()}`;
// Checks run on their own after load and after every change; wait until none is running or queued.
const SETTLE = `const settle=async()=>{let calm=0;for(let n=0;n<1200&&calm<8;n++){await new Promise(r=>setTimeout(r,25));calm=s.p.adapterCheckRunning||s.p.adapterRepairRunning||s.p.checkTimer!==null?0:calm+1;}if(calm<8)throw new Error('the isolated fixture kept checking');};`;
const fixture = (body) => evaluate(`(async()=>{const s=globalThis[${JSON.stringify(key)}];${SETTLE}${body}})()`);
// The real confirmation modal of this fixture, found by the fixture path it lists.
const MODAL = `const findModal=async(existing,needle)=>{for(let n=0;n<100;n++){const modal=Array.from(document.querySelectorAll('.modal-container')).find(m=>!existing.has(m)&&m.textContent.includes(needle));if(modal)return modal;await new Promise(r=>setTimeout(r,20));}return null;};`;
async function write(file, data) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data); }
try {
	await write(path.join(temporary, 'vault/skills/drawing/SKILL.md'), '---\nname: drawing\ndescription: Draw a diagram.\n---\n# Drawing\nFULL DRAWING RULES\n');
	await write(path.join(temporary, 'vault/skills/drawing/references/support.md'), '# Support\n');
	await write(path.join(temporary, 'vault/skills/new-skill/SKILL.md'), '---\nname: new-skill\ndescription: A missing installation.\n---\n# New skill\n');
	await write(path.join(temporary, 'vault/skills/broken.md'), '# Broken\n\nRequired [resource](references/missing.md).\n');
	await write(path.join(temporary, 'vault/skills-manifest.json'), JSON.stringify({ schema_version: 1, total_skills: 3, skills: [
		{ name: 'drawing', shared_file: 'drawing/SKILL.md', adapters: { codex: true } },
		{ name: 'new-skill', shared_file: 'new-skill/SKILL.md', adapters: { codex: true } },
		{ name: 'broken', shared_file: 'broken.md', adapters: { codex: true } },
	] }));
	await write(path.join(temporary, 'runtime/drawing/SKILL.md'), 'USER OWNED SKILL');
	await write(path.join(temporary, 'styles.css'), await fs.readFile(path.join(repo, 'styles.css')));
	const source = await fs.readFile(path.join(repo, 'main.js'), 'utf8');
	await write(path.join(temporary, 'main.js'), source + `\n;globalThis[${JSON.stringify(key)}]={api:require('obsidian'),Original:module.exports.default};module.exports={default:class extends module.exports.default{async onload(){}async loadCSS(){}}};`);
	const opened = await evaluate(`(async()=>{
		const root=${JSON.stringify(temporary)},fs=require('node:fs').promises,path=require('node:path'),key=${JSON.stringify(key)};
		const appCopy=Object.create(app),vaultCopy=Object.create(app.vault),adapter=Object.create(app.vault.adapter);
		adapter.read=(file)=>fs.readFile(file,'utf8');adapter.getBasePath=()=>path.join(root,'vault');
		Object.defineProperty(vaultCopy,'adapter',{value:adapter});
		vaultCopy.getName=()=> 'Package test';vaultCopy.getMarkdownFiles=()=>[{name:'SKILL.md',path:'skills/drawing/SKILL.md'}];
		vaultCopy.read=(file)=>fs.readFile(path.join(root,'vault',file.path),'utf8');vaultCopy.on=()=>({});
		Object.defineProperty(appCopy,'vault',{value:vaultCopy});
		// The plugin redraws its own views after every check, repair and settings change; hand it the fixture view.
		const workspace=Object.create(app.workspace);workspace.getLeavesOfType=()=>globalThis[key]?.view?[{view:globalThis[key].view}]:[];workspace.on=()=>({});workspace.onLayoutReady=(fn)=>fn();
		Object.defineProperty(appCopy,'workspace',{value:workspace});
		const manager=new app.plugins.constructor(appCopy);manager.isEnabled=()=>true;
		const id='switchboard-isolated-package-test';manager.manifests[id]={id,name:'Package test',version:'0.6.0',minAppVersion:'1.8.7',dir:root};
		await manager.loadPlugin(id);
		// The loader reads main.js from the temporary root; the instance gets the vault-relative
		// dir Obsidian gives a real plugin, so its snapshots and install ledger land inside the vault.
		const s=globalThis[key],p=new s.Original(appCopy,{...manager.manifests[id],dir:'.obsidian/plugins/'+id});
		s.manager=manager;s.p=p;s.language='zh-CN';
		${SETTLE}
		// The language follows Obsidian; the fixture borrows it so both languages can be read without restarting.
		Object.defineProperty(p,'language',{get:()=>s.language,configurable:true});
		p.loadData=async()=>({autoScan:false,roots:[{id:'source',label:'Source',kind:'vault',path:'skills',enabled:true}],syncRootId:'source',targets:[{id:'codex',label:'Codex',path:path.join(root,'runtime'),mode:'copy',runtime:'codex',enabled:true}]});
		p.saveData=async(data)=>{s.shared=structuredClone(data);};Object.defineProperty(p,'machineSettingsPath',{get:()=>path.join(root,'machine/settings.json')});
		Object.defineProperty(p,'packageRegistryPath',{value:path.join(root,'packages.json')});
		p.registerView=(_type,factory)=>s.factory=factory;p.addRibbonIcon=()=>document.createElement('div');p.addCommand=()=>{};p.addSettingTab=(tab)=>s.tab=tab;p.registerEvent=()=>{};
		await p.load();await p.checkAdapters(false);await settle();
		s.previousLeaf=app.workspace.activeLeaf;s.leaf=app.workspace.getLeaf(true);
		s.view=s.factory(s.leaf);await s.view.onOpen();
		s.host=document.createElement('div');s.host.className='switchboard-isolated-test';s.host.style.cssText='position:fixed;left:40px;top:40px;width:calc(100vw - 80px);height:calc(100vh - 80px);display:block;z-index:9999;overflow:auto;background:var(--background-primary)';document.body.appendChild(s.host);s.host.appendChild(s.view.containerEl);
		s.style=document.createElement('style');s.style.textContent=await fs.readFile(path.join(root,'styles.css'),'utf8');document.head.appendChild(s.style);
		s.view.containerEl.style.cssText='height:100%;width:100%;display:flex;flex-direction:column';
		await settle();
		const target=s.host.querySelector('.ssb-deck-target-button');
		return {version:p.manifest.version,source:p.settings.roots[0].path,states:p.targetChecks.flatMap(c=>c.result.native?.installs??[]).map(i=>i.state),
			repair:s.host.querySelector('.skill-switchboard-main-actions .mod-cta')?.textContent.trim()??null,
			target:{name:target?.querySelector('.ssb-deck-target-name')?.textContent,status:target?.querySelector('.ssb-deck-target-status')?.textContent},
			panelOpen:!s.host.querySelector('.ssb-deck-detail').hidden,headings:s.host.querySelectorAll('h1,h2').length};
	})()`);
	assert.equal(opened.version, '0.6.0');
	assert.deepEqual(opened.states, ['update', 'missing', 'blocked']);
	assert.equal(opened.repair, '一键修复', 'a target with copies to write shows Repair all');
	assert.equal(opened.target.name, 'Codex');
	assert.ok(['存在漂移', '部分技能需处理'].includes(opened.target.status), opened.target.status);
	assert.equal(opened.panelOpen, false, 'details wait for a click');
	assert.equal(opened.headings, 0);

	// The plan moved into the agent's details: open them from the list.
	const detail = await fixture(`
		s.host.querySelector('.ssb-deck-target-button').click();
		const d=s.host.querySelector('.ssb-deck-detail');
		return {open:!d.hidden,title:d.querySelector('.ssb-deck-detail-title').textContent,text:d.textContent,
			plan:d.querySelector('.skill-switchboard-install-plan h4')?.textContent,
			groups:Array.from(d.querySelectorAll('[data-install-group]')).map(g=>({action:g.dataset.installGroup,open:g.open,text:g.textContent}))};
	`);
	assert.equal(detail.open, true);
	assert.equal(detail.title, `Codex · ${opened.target.status}`);
	assert.equal(detail.plan, '分发计划 · 1 待安装 · 1 待覆盖 · 1 受阻');
	assert(detail.text.includes('待按源覆盖'));
	assert(!detail.text.includes('检查并替换冲突副本'));
	assert.deepEqual(detail.groups.map((group) => group.action), ['blocked', 'install', 'update']);
	assert.deepEqual(detail.groups.map((group) => group.open), [true, false, false]);
	assert(detail.groups[0].text.includes('missing.md'));

	const bilingual = await fixture(`
		const out=[];
		for(const language of ['en','zh-CN']){
			s.language=language;s.view.distributionBoard?.close();s.view.renderIndex();
			s.host.querySelector('.ssb-deck-target-button').click();
			const d=s.host.querySelector('.ssb-deck-detail');
			out.push({language,title:d.querySelector('.ssb-deck-detail-title').textContent,plan:d.querySelector('.skill-switchboard-install-plan h4')?.textContent,
				repair:s.host.querySelector('.skill-switchboard-main-actions .mod-cta')?.textContent.trim(),
				quiet:Array.from(s.host.querySelectorAll('.skill-switchboard-utility-actions button')).map(b=>b.getAttribute('aria-label')),
				resolve:Array.from(s.host.querySelectorAll('button')).some(b=>b.textContent===(language==='en'?'Review and replace conflicting copies':'检查并替换冲突副本')),
				wrapperOption:s.host.textContent.includes('Wrapper')});
		}
		s.view.distributionBoard?.close();return out;
	`);
	const [en, zh] = bilingual;
	assert.equal({ 'Drift detected': '存在漂移', 'Some skills need attention': '部分技能需处理' }[en.title.replace(/^Codex · /, '')], zh.title.replace(/^Codex · /, ''), `${en.title} / ${zh.title}`);
	assert.equal(en.plan, 'Distribution plan · 1 to install · 1 to overwrite · 1 blocked');
	assert.equal(zh.plan, '分发计划 · 1 待安装 · 1 待覆盖 · 1 受阻');
	assert.deepEqual([en.repair, zh.repair], ['Repair all', '一键修复']);
	assert.match(en.quiet[0], /^Refresh and check/);
	assert.match(zh.quiet[0], /^刷新并检查/);
	assert.deepEqual([en.quiet[1], zh.quiet[1]], ['Settings', '设置']);
	assert(bilingual.every((item) => !item.resolve && !item.wrapperOption));
	// Use the real confirmation UI: cancel and verify no disk or source changes.
	{
		const cancelled = await fixture(`${MODAL}
			await settle();
			const existing=new Set(document.querySelectorAll('.modal-container'));const pending=s.p.repairAllAdapters();
			const modal=await findModal(existing,${JSON.stringify(temporary)});
			if(!modal)throw new Error('The isolated fixture confirmation did not open');
			const text=modal.textContent;modal.querySelector('.modal-button-container button:not(.mod-warning)').click();await pending;
			return {text,state:s.p.targetChecks[0].result.native.installs[0].state};
		`);
		assert(cancelled.text.includes('1 待安装'));
		assert(cancelled.text.includes('1 待覆盖'));
		assert(cancelled.text.includes('1 受阻'));
		assert(cancelled.text.includes('快照'), 'the confirmation says each overwrite is snapshotted first');
		assert(!cancelled.text.includes('不保留历史备份'));
		assert(cancelled.text.includes('不会回写来源'));
		assert.equal(cancelled.state, 'update');
	}
	assert.equal(await fs.readFile(path.join(temporary, 'runtime/drawing/SKILL.md'), 'utf8'), 'USER OWNED SKILL');
	await assert.rejects(fs.access(path.join(temporary, 'runtime/new-skill')), { code: 'ENOENT' });
	if (screenshot && await evaluate('document.visibilityState') !== 'visible') {
		console.log('Screenshot skipped: the host window is hidden; live DOM layout and interaction checks still run.');
	} else if (screenshot) {
		const visible = await fixture(`
			s.host.querySelector('.ssb-deck-target-button').click();
			const frame=()=>Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,250))]);
			const planEl=s.host.querySelector('.ssb-deck-detail .skill-switchboard-install-plan');planEl.scrollIntoView({block:'start'});await frame();
			const header=s.host.querySelector('.skill-switchboard-header').getBoundingClientRect();
			s.view.contentEl.scrollTop-=Math.max(0,header.bottom-planEl.getBoundingClientRect().top+16);await frame();
			const rect=s.host.getBoundingClientRect(),plan=planEl.getBoundingClientRect();
			return {width:rect.width,height:rect.height,planWidth:plan.width,planHeight:plan.height,
				headingClear:plan.top>=s.host.querySelector('.skill-switchboard-header').getBoundingClientRect().bottom,
				onTop:s.host.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))};
		`);
		assert(visible.width > 300 && visible.height > 300 && visible.planWidth > 100 && visible.planHeight > 100 && visible.onTop, JSON.stringify(visible));
		assert(visible.headingClear, 'sticky header must not hide the fixture plan heading');
		await obsidian.screenshot(screenshot);
		await fixture('s.view.distributionBoard?.close();return true;');
		console.log('Isolated visual fixture is visible:', JSON.stringify(visible));
	}
	// Settings rendering uses the actual Obsidian controls, outside the real settings tab.
	const settings = await fixture(`s.tab.containerEl=document.createElement('div');s.host.appendChild(s.tab.containerEl);s.tab.display();return {text:s.tab.containerEl.textContent,options:Array.from(s.tab.containerEl.querySelectorAll('option')).map(o=>o.value)};`);
	assert(settings.text.includes('完整技能包'));
	assert(!settings.options.includes('wrapper') && !settings.options.includes('symlink'));
	// Confirm once in this isolated fixture only; real Agent folders stay untouched.
	const repaired = await fixture(`${MODAL}
		await settle();
		const existing=new Set(document.querySelectorAll('.modal-container'));const pending=s.p.repairAllAdapters();
		const modal=await findModal(existing,${JSON.stringify(temporary)});
		if(!modal)throw new Error('Isolated repair confirmation missing');
		modal.querySelector('.modal-button-container button.mod-warning').click();await pending;await settle();
		return {states:s.p.targetChecks[0].result.native.installs.map(i=>i.state),
			repair:Boolean(s.host.querySelector('.skill-switchboard-main-actions .mod-cta')),
			status:s.host.querySelector('.ssb-deck-target-status')?.textContent};
	`);
	assert.deepEqual(repaired.states, ['current', 'current', 'blocked']);
	assert.equal(repaired.repair, false, 'Repair all leaves once only a copy it cannot write remains');
	assert.equal(repaired.status, '部分技能需处理', 'the board still flags the blocked copy');
	assert.match(await fs.readFile(path.join(temporary, 'runtime/drawing/SKILL.md'), 'utf8'), /FULL DRAWING RULES/);
	assert.equal(await fs.readFile(path.join(temporary, 'runtime/drawing/references/support.md'), 'utf8'), '# Support\n');
	await fs.access(path.join(temporary, 'runtime/new-skill/SKILL.md'));
	await assert.rejects(fs.access(path.join(temporary, 'runtime/drawing/.skill-switchboard.json')), { code: 'ENOENT' });
	assert(!(await fs.readdir(path.join(temporary, 'runtime'))).some(name=>name.startsWith('.skill-switchboard-')));
	assert.equal(await fs.readFile(path.join(temporary, 'vault/skills/drawing/SKILL.md'), 'utf8'), '---\nname: drawing\ndescription: Draw a diagram.\n---\n# Drawing\nFULL DRAWING RULES\n');
	// Exercise the real toggle and consent modal, then let background events do the writes.
	await write(path.join(temporary, 'vault/skills/references/missing.md'), '# Restored required resource\n');
	await fixture(`await settle();await s.p.checkAdapters(false);await settle();s.tab.update=()=>s.tab.display();s.tab.display();return true;`);
	for (const accept of [false, true]) {
		const consent = await fixture(`${MODAL}
			const existing=new Set(document.querySelectorAll('.modal-container')),original=s.p.setAutoDistributionEnabled.bind(s.p),pending=new Set();
			// The toggle calls again with the value the grant settled on; wait for every
			// call the click set off, so the next round does not race the last one.
			s.p.setAutoDistributionEnabled=value=>{const call=original(value);pending.add(call);void call.finally(()=>pending.delete(call));return call;};
			const row=Array.from(s.tab.containerEl.querySelectorAll('.setting-item')).find(el=>el.querySelector('.setting-item-name')?.textContent==='自动分发');
			if(!row)throw new Error('Automatic toggle missing');
			row.querySelector('.checkbox-container').click();
			const modal=await findModal(existing,'允许今后');
			if(!modal)throw new Error('Local authorization modal missing');
			const text=modal.textContent;modal.querySelector(${JSON.stringify(accept ? '.modal-button-container button.mod-warning' : '.modal-button-container button:not(.mod-warning)')}).click();
			while(pending.size)await Promise.allSettled([...pending]);
			s.p.setAutoDistributionEnabled=original;
			return {enabled:s.p.settings.autoDistribute,scope:s.p.settings.autoDistributeScope,text,shared:s.shared,
				mark:s.host.querySelector('.skill-switchboard-auto')?.textContent??null};
		`);
		assert.equal(consent.enabled, accept); assert.equal(consent.scope.length, accept ? 64 : 0);
		assert(consent.text.includes('快照') && consent.text.includes(temporary));
		assert(!consent.text.includes('不保留历史备份'));
		assert.equal(consent.shared.autoDistribute, undefined); assert.equal(consent.shared.autoDistributeScope, undefined);
		assert.equal(consent.mark, accept ? '自动分发已开启' : null, 'the toolbar says when automatic distribution is on');
	}
	const automatic = await fixture(`for(let n=0;n<400;n++){if(s.p.lastRepairSummary?.repair.status==='passed'&&!s.p.adapterRepairRunning)break;await new Promise(r=>setTimeout(r,20));}return {status:s.p.lastRepairSummary?.repair.status,states:s.p.targetChecks[0].result.native.installs.map(i=>i.state)};`);
	assert.equal(automatic.status, 'passed'); assert.deepEqual(automatic.states, ['current', 'current', 'current']);
	await write(path.join(temporary, 'vault/skills/drawing/references/support.md'), '# Support revised automatically\n');
	const updated = await fixture(`const before=s.p.lastRepairSummary;s.p.onVaultChanged('skills/drawing/references/support.md');for(let n=0;n<500;n++){if(s.p.lastRepairSummary!==before&&s.p.lastRepairSummary?.repair.status==='passed'&&!s.p.adapterRepairRunning)break;await new Promise(r=>setTimeout(r,20));}return {newRun:s.p.lastRepairSummary!==before,status:s.p.lastRepairSummary?.repair.status,changed:s.p.lastRepairSummary?.details.flatMap(d=>d.repair.native?.changedSkills??[])};`);
	assert.equal(updated.newRun, true); assert.equal(updated.status, 'passed'); assert.deepEqual(updated.changed, ['drawing']);
	assert.equal(await fs.readFile(path.join(temporary, 'runtime/drawing/references/support.md'), 'utf8'), '# Support revised automatically\n');
	const revoked = await fixture(`await settle();s.p.settings.targets[0].path=${JSON.stringify(path.join(temporary, 'not-authorized'))};await s.p.saveSettings();await settle();return {enabled:s.p.settings.autoDistribute,scope:s.p.settings.autoDistributeScope,mark:Boolean(s.host.querySelector('.skill-switchboard-auto'))};`);
	assert.equal(revoked.enabled, false); assert.equal(revoked.scope, '');
	assert.equal(revoked.mark, false, 'the automatic mark leaves with the authorization');
	await assert.rejects(fs.access(path.join(temporary, 'not-authorized')), { code: 'ENOENT' });
	console.log('Real Obsidian package UI passed: isolated loader/app/vault, the plan in the agent\'s details in both languages, Repair all only while a copy can be written, one authoritative repair confirmation, cancel writes nothing, overwrite keeps no receipts or temporary originals, and unrelated live files stay untouched.');
	console.log('Automatic UI passed: actual toggle, cancel/grant modal, local-only consent, the toolbar mark, background source/resource updates, and scope-change revocation.');
} finally {
	try { await evaluate(`(async()=>{const s=globalThis[${JSON.stringify(key)}];if(!s)return true;await s.view?.onClose();s.host?.remove();s.style?.remove();s.leaf?.detach();if(s.previousLeaf)await app.workspace.revealLeaf(s.previousLeaf);s.p?.unload();await s.manager?.unloadPlugin('switchboard-isolated-package-test');delete globalThis[${JSON.stringify(key)}];return true;})()`); }
	finally {
		obsidian.close();
		assert(path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep));
		await fs.rm(temporary, { recursive: true, force: true });
	}
}

import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import esbuild from 'esbuild';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'skill-switchboard-lifecycle-'));
const vaultPath=path.join(tempRoot,'vault');
const machineDir=path.join(tempRoot,'machine');
await fs.mkdir(vaultPath);
await fs.mkdir(machineDir,{recursive:true});
const statusPath=path.join(machineDir,'status.json');
const legacyVaultStatusPath=path.join(vaultPath,'.skill-switchboard-status.json');
const legacyAt='2026-10-16T16:30:00.000Z';
await fs.writeFile(statusPath,JSON.stringify({schemaVersion:1,writtenAt:legacyAt,pluginVersion:'0.3.1',lastCheck:{status:'passed',exitCode:0,at:legacyAt,output:'legacy check preserved'},currentCheck:{state:'passed',updatedAt:legacyAt}}));
const previousWindow=globalThis.window;
const previousDocument=globalThis.document;
globalThis.document={};
const timers=new Map();let timerId=0;
globalThis.window={setTimeout:(fn,delay=0)=>{const id=++timerId;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++timerId};
let plugin, automaticPlugin;
const stub=`export class Plugin{constructor(app){this.app=app;this.manifest={version:'fixture'};this.intervals=[];}async loadData(){return this.app.saved;}async saveData(data){this.app.saved=structuredClone(data);}registerView(){}addRibbonIcon(){}addSettingTab(tab){this.settingTab=tab;}addCommand(){}registerEvent(){}registerInterval(id){this.intervals.push(id);}}
export class PluginSettingTab{constructor(app,plugin){this.app=app;this.plugin=plugin;}}
export function addIcon(){} export class ItemView{} export class Modal{constructor(){if(globalThis.fixtureModalThrow)throw new Error('fixture modal failure');this.buttons=[];this.titleEl={setText(){}};this.contentEl={createEl(){return{};},createDiv:()=>({createEl:()=>{const button={listeners:{},addEventListener(event,callback){this.listeners[event]=callback;}};this.buttons.push(button);return button;}})};}open(){globalThis.fixtureModalOnOpen?.();const button=globalThis.fixtureModalConfirm?this.buttons.at(-1):this.buttons[0];button?.listeners.click?.();}close(){this.onClose?.();}} export class Notice{constructor(message){globalThis.fixtureNotices++;globalThis.fixtureNoticeMessages.push(message);this.messageEl={createEl(){return{addEventListener(){}};}};}}
export class Setting{} export class TFile{} export class Scope{register(){return{};}} export const setIcon=()=>{};export const requireApiVersion=()=>false;export function getLanguage(){return globalThis.fixtureLanguage??'en';}`;
const eventHub=()=>{const callbacks=new Map();return{on(name,callback){const list=callbacks.get(name)||[];list.push(callback);callbacks.set(name,list);return{};},emit(name,...args){for(const callback of callbacks.get(name)||[])callback(...args);}};};
const waitForStatus=async predicate=>{for(let i=0;i<100;i++){try{const value=JSON.parse(await fs.readFile(statusPath,'utf8'));if(predicate(value))return value;}catch{}await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('Timed out waiting for diagnostic status update.');};
globalThis.fixtureNotices=0;
globalThis.fixtureNoticeMessages=[];
globalThis.fixtureModalConfirm=false;
globalThis.fixtureModalThrow=false;
try{
    const bundle=path.join(tempRoot,'main.cjs');
    await esbuild.build({entryPoints:[path.join(repo,'src/main.ts')],bundle:true,platform:'node',format:'cjs',outfile:bundle,logLevel:'silent',plugins:[{name:'obsidian-fixture',setup(build){build.onResolve({filter:/^obsidian$/},()=>({path:'obsidian',namespace:'fixture'}));build.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:stub,loader:'js'}));build.onResolve({filter:/^virtual:skill-switchboard-build-info$/},()=>({path:'build-info',namespace:'fixture-build-info'}));build.onLoad({filter:/.*/,namespace:'fixture-build-info'},()=>({contents:"export const BUILD_ID = 'fixture-build-001';",loader:'js'}));}}]});
    const imported=await import(pathToFileURL(bundle).href);
    const Plugin=imported.default.default??imported.default;
    const recoveredRoot={id:'recovered',kind:'external',label:'Recovered',path:'~/skills',enabled:true};
    const recoveredTarget={id:'recovered-target',runtime:'codex',mode:'wrapper',enabled:true,path:'~/.codex/skills',label:'Codex'};
    const newRuntimeTargets=['claude-code','cursor','gemini-cli','custom'].map(runtime=>({id:`target-${runtime}`,runtime,mode:'copy',enabled:true,path:`~/.${runtime}/skills`,label:runtime}));
    const filteredTarget={id:'filtered-target',runtime:'claude-code',mode:'copy',enabled:true,path:'~/project/.claude/skills',label:'Project',includeSkills:['  beta ','alpha','beta',''],excludeSkills:[]};
    const recoveredHarness={id:'recovered-harness',label:'Harness',command:'agent run',enabled:true};
    const settingsFixture=new Plugin({saved:{
        roots:[null,{id:42,label:'invalid',path:'bad',kind:'vault',enabled:true},recoveredRoot,recoveredRoot],
        targets:[{id:'invalid',label:'Invalid',path:'bad',mode:'wrapper',runtime:'unknown',enabled:true},{id:'bad-filter-type',label:'BadFilter1',path:'~/a',mode:'copy',runtime:'codex',enabled:true,includeSkills:'not-an-array'},{id:'bad-filter-elem',label:'BadFilter2',path:'~/b',mode:'copy',runtime:'codex',enabled:true,excludeSkills:[123]},recoveredTarget,recoveredTarget,...newRuntimeTargets,filteredTarget],
        harnesses:[{id:'invalid',label:'Invalid',command:'run',enabled:'yes'},recoveredHarness],
        language:'fr',viewLocation:'popup',autoScan:'false',autoCheck:0,showDistributionBoard:'false',scanDelayMs:'fast',syncRootId:42,syncManifestPath:[],
    }});
    await settingsFixture.loadSettings();
    assert.deepEqual(settingsFixture.settings.roots,[recoveredRoot],'malformed and duplicate roots are removed while valid paths survive');
    assert.deepEqual(settingsFixture.settings.targets,[{...recoveredTarget,mode:'copy'},...newRuntimeTargets,{id:'filtered-target',runtime:'claude-code',mode:'copy',enabled:true,path:'~/project/.claude/skills',label:'Project',includeSkills:['alpha','beta']}],'targets with unknown runtimes or malformed skill filters are rejected while valid normalized filters persist');
    assert.equal(settingsFixture.settings.harnesses,undefined,'retired harness records never reach active settings');
    assert.equal(settingsFixture.settings.language,'en');assert.equal(settingsFixture.settings.autoScan,false);assert.equal(settingsFixture.settings.autoCheck,true);
    assert.equal(settingsFixture.settings.viewLocation,'center','an invalid opening location recovers to the centered default');
    assert.equal(settingsFixture.settings.showDistributionBoard,true);assert.equal(settingsFixture.settings.scanDelayMs,500);
    assert.equal(settingsFixture.settings.syncRootId,'recovered');assert.equal(settingsFixture.settings.syncManifestPath,'');
    assert.equal(globalThis.fixtureNotices,1);assert.match(globalThis.fixtureNoticeMessages.at(-1),/Some saved settings were invalid/,'settings recovery is shown in the interface language');
    globalThis.fixtureLanguage='zh-TW';settingsFixture.app.saved={roots:{invalid:true},targets:'invalid',harnesses:null,language:'en'};
    await settingsFixture.loadSettings();
    assert.deepEqual(settingsFixture.settings.roots,[{id:'vault-skills',label:'Vault skills',path:'skills',kind:'vault',enabled:true}],'non-array data falls back to a usable default root instead of crashing startup');
    assert.deepEqual(settingsFixture.settings.targets,[]);assert.equal(settingsFixture.settings.harnesses,undefined);
    assert.equal(globalThis.fixtureNotices,2);assert.match(globalThis.fixtureNoticeMessages.at(-1),/部分已保存设置格式无效/,'a Chinese Obsidian gets Chinese notices, whatever language 0.9.x saved');delete globalThis.fixtureLanguage;
    settingsFixture.app.saved={roots:[],targets:[],harnesses:'retired-invalid-data',syncRootId:''};
    await settingsFixture.loadSettings();assert.deepEqual(settingsFixture.settings.roots,[],'an intentional empty source list stays empty');
    assert.equal(globalThis.fixtureNotices,2,'retired harness data does not trigger a recovery notice');
    settingsFixture.app.saved=null;await settingsFixture.loadSettings();assert.equal(globalThis.fixtureNotices,2,'a fresh install with no saved data is not reported as corrupt');
    globalThis.fixtureNotices=0;globalThis.fixtureNoticeMessages=[];
    const vaultEvents=eventHub(),workspaceEvents=eventHub();let content='---\nname: test\ndescription: Fixture\n---\n# Test\n',vaultScans=0;
    const root={id:'team',kind:'vault',label:'Team',path:'team/skills',enabled:true};
    const target={id:'agent',runtime:'codex',mode:'copy',enabled:true,path:path.join(tempRoot,'runtime'),label:'Agent'};
    const app={saved:{roots:[root],targets:[target],harnesses:[],language:'zh-CN',autoScan:false,autoCheck:false,scanDelayMs:500,showDistributionBoard:true},vault:{...vaultEvents,getMarkdownFiles:()=>{vaultScans++;return[{path:'team/skills/test.md',name:'test.md'},{path:'other/skills/new.md',name:'new.md'}];},read:async()=>content,adapter:{getBasePath:()=>vaultPath}},workspace:{...workspaceEvents,layoutReady:true,getLeavesOfType:()=>[],onLayoutReady:callback=>callback()}};
    plugin=new Plugin(app);Object.defineProperty(plugin,'machineSettingsPath',{get:()=>path.join(tempRoot,'machine','settings.json')});
    await plugin.onload();assert.equal(plugin.settings.syncRootId,'team');assert.equal(plugin.settings.language,'zh-CN','the 0.9.x language still loads, so it can be written back');assert.equal(plugin.language,'en','the interface follows Obsidian instead');assert.deepEqual(plugin.settings.roots,[root]);
    assert.equal(app.saved.roots,undefined,'legacy source paths are removed from shared settings after successful local migration');
    assert.deepEqual(JSON.parse(await fs.readFile(plugin.machineSettingsPath,'utf8')).connections.targets,[target]);
    const upgradedStatus=await waitForStatus(value=>value.buildId==='fixture-build-001');assert.equal(upgradedStatus.pluginVersion,'fixture');assert.equal(upgradedStatus.lastCheck.output,'legacy check preserved');assert.equal(upgradedStatus.currentCheck.state,'stale');
    const tab=plugin.settingTab,sectionCalls=[];
    const sectionMethods=['renderRoots','renderSyncSource','renderExternalPackages','renderTargets'];
    tab.renderSection=(_setting,render)=>render({});
    for(const method of sectionMethods)tab[method]=()=>sectionCalls.push(method);
    for(const definition of tab.getSettingDefinitions())if(definition.render)definition.render({});
    assert.deepEqual(sectionCalls,sectionMethods,'native settings definitions must actually invoke every dynamic editor');
    delete tab.renderSection;for(const method of sectionMethods)delete tab[method];
    let settingRefreshes=0;tab.refreshTab=()=>{settingRefreshes++;};
    const controlKeys=tab.getSettingDefinitions().map(definition=>definition.control?.key).filter(Boolean);
    assert.deepEqual(controlKeys,['autoDistribute'],'automatic distribution is the one switch left in the settings tab');
    for(const [key,value] of [['language','en'],['viewLocation','sidebar'],['autoCheck',false],['scanDelayMs',100],['unknown',true]])await assert.rejects(()=>tab.setControlValue(key,value),/Unsupported setting key/);
    assert.equal(settingRefreshes,0,'rejected keys change nothing');
    await plugin.saveSettings();
    assert.deepEqual([app.saved.language,app.saved.viewLocation,app.saved.autoCheck,app.saved.showDistributionBoard],['zh-CN','center',false,true],'0.9.x preferences stay in data.json, unread, so a downgrade keeps them');assert.equal(app.saved.roots,undefined);
    delete tab.refreshTab;
    const workspace=app.workspace, centerArea={}, sidebarArea={};
    let activeViewLeaf=null, revealedLeaf=null, centerOpens=0;
    const makeViewLeaf=(area)=>({
        parent:{parent:area},
        async setViewState(state){this.state=state;activeViewLeaf=this;},
        detach(){this.detached=true;if(activeViewLeaf===this)activeViewLeaf=null;},
    });
    workspace.getLeavesOfType=()=>activeViewLeaf?[activeViewLeaf]:[];
    workspace.getLeaf=(kind)=>{assert.equal(kind,'tab');centerOpens++;return makeViewLeaf(centerArea);};
    workspace.getRightLeaf=()=>{throw new Error('the switchboard never moves itself into the sidebar');};
    workspace.revealLeaf=async(leaf)=>{revealedLeaf=leaf;};
    await plugin.activateView();
    assert.equal(centerOpens,1,'a new switchboard opens as a tab in the main area');assert.equal(revealedLeaf,activeViewLeaf);assert.equal(activeViewLeaf.state.type,'skill-switchboard-view');
    const openedLeaf=activeViewLeaf;await plugin.activateView();
    assert.equal(centerOpens,1,'opening it again reveals the open one instead of adding a tab');assert.equal(revealedLeaf,openedLeaf);
    openedLeaf.parent.parent=sidebarArea;await plugin.activateView();
    assert.equal(centerOpens,1);assert.equal(revealedLeaf,openedLeaf);assert.notEqual(openedLeaf.detached,true,'a switchboard dragged to the sidebar stays there');
    activeViewLeaf.detach();activeViewLeaf=null;
    workspace.getLeavesOfType=()=>[];
    let writes=0,checks=0;
    const pass={status:'passed',output:'ok',exitCode:0};
    const provider={id:'fixture',inspectManifest:async()=>({...pass,snapshot:{},resources:{status:'passed',packages:[],crossDevice:'unverified'}}),checkRuntime:async()=>{checks++;return pass;},repairRuntime:async()=>{writes++;return pass;}};
    plugin.syncProvider=provider;await plugin.checkAdapters(false);assert.equal(plugin.checksStale,false);assert.equal(checks,1);assert.equal(globalThis.fixtureNotices,0);
    let diagnostic=JSON.parse(await fs.readFile(statusPath,'utf8'));assert.equal(diagnostic.schemaVersion,2);assert.equal(diagnostic.pluginVersion,'fixture');assert.equal(diagnostic.buildId,'fixture-build-001');assert.equal(diagnostic.currentCheck.state,'passed');assert.match(diagnostic.lastCheck.output,/ok/);assert.equal(diagnostic.vaultPath,undefined);assert.equal(diagnostic.roots,undefined);assert.equal(diagnostic.targets,undefined);assert(!JSON.stringify(diagnostic).includes(tempRoot),'synced diagnostics omit machine-specific configuration paths');
    await assert.rejects(fs.access(legacyVaultStatusPath),{code:'ENOENT'},'diagnostic status is never written into the vault root');
    plugin.syncProvider={...provider,checkRuntime:async()=>{throw new Error('fixture check failure at /Users/local/path C:\\Users\\local\\path');}};await plugin.checkAdapters(false);diagnostic=JSON.parse(await fs.readFile(statusPath,'utf8'));assert.equal(diagnostic.currentCheck.state,'failed');assert.equal(diagnostic.lastCheck.output,'fixture check failure at /Users/local/path C:\\Users\\local\\path','failure output remains verbatim for diagnosis');
    plugin.syncProvider=provider;await plugin.checkAdapters(false);
    content+='Changed.\n';app.vault.emit('modify',{path:'team/skills/test.md'});assert.equal(plugin.checksStale,true);assert.equal(plugin.adapterCheck,null);assert.deepEqual(plugin.targetChecks,[]);assert.equal(timers.size,1,'a source change queues one quiet read-only check');
    diagnostic=await waitForStatus(value=>value.currentCheck?.state==='stale');assert.match(diagnostic.currentCheck.reason,/changed/);assert.match(diagnostic.lastCheck.output,/ok/,'stale state keeps the last completed check as history');
    assert.notEqual(plugin.latestCheckOutput(),'ok','stale diagnostics cannot copy an old success');
    await plugin.saveSettings();assert.equal(timers.size,1,'saving settings keeps one check queued, not two');
    const fire=()=>{const queued=[...timers.keys()];for(const id of queued){const timer=timers.get(id);if(!timer)continue;timers.delete(id);timer.fn();}};
    const settle=async()=>{for(let i=0;i<200&&plugin.adapterCheckRunning;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(plugin.adapterCheckRunning,false);};
    fire();await settle();assert.equal(plugin.checksStale,false);assert.equal(plugin.adapterCheck.status,'passed');assert.equal(writes,0);assert.equal(globalThis.fixtureNotices,0);
    let release,started;
    const start=new Promise(resolve=>{started=resolve;});
    plugin.syncProvider={...provider,checkRuntime:async()=>{started();return await new Promise(resolve=>{release=resolve;});}};
    const oldRun=plugin.checkAdapters(false);await start;diagnostic=await waitForStatus(value=>value.currentCheck?.state==='running');content+='Changed again.\n';app.vault.emit('modify',{path:'team/skills/test.md'});await waitForStatus(value=>value.currentCheck?.state==='stale');release(pass);await oldRun;
    assert.equal(plugin.checksStale,true,'a late result must not restore the old green light');assert.equal(plugin.adapterCheck,null);assert.deepEqual(plugin.targetChecks,[]);assert.equal(timers.size,1,'schedule exactly one follow-up');
    diagnostic=JSON.parse(await fs.readFile(statusPath,'utf8'));assert.equal(diagnostic.currentCheck.state,'stale','discarded late results must not restore the persisted green light');
    plugin.syncProvider=provider;fire();await settle();assert.equal(plugin.checksStale,false);
    Object.defineProperty(plugin,'packageRegistryPath',{get:()=>path.join(tempRoot,'local-only','packages.json')});
    plugin.index.skills[0].frontmatter.package_id='drawing';
    const savedBefore=structuredClone(app.saved);
    await plugin.saveExternalPackagePath('drawing',path.join(tempRoot,'toolkit'));
    assert.equal(plugin.checksStale,true,'local package settings invalidate old readiness');
    assert.deepEqual(app.saved,savedBefore,'local paths never enter synced plugin settings');
    const registry=JSON.parse(await fs.readFile(plugin.packageRegistryPath,'utf8'));assert.equal(registry.packages.drawing,path.join(tempRoot,'toolkit').replaceAll(path.sep,'/'));
    await assert.rejects(()=>plugin.saveExternalPackagePath('unknown',path.join(tempRoot,'toolkit')));
    await assert.rejects(()=>plugin.saveExternalPackagePath('drawing',path.join(vaultPath,'toolkit')));
    await assert.rejects(()=>plugin.saveExternalPackagePath('drawing',tempRoot),/must not overlap the vault or canonical source/,'a package root containing the vault is rejected before saving');
    const vaultToolkit=path.join(vaultPath,'vault-toolkit'),vaultAlias=path.join(tempRoot,'vault-toolkit-link');
    await fs.mkdir(vaultToolkit);await fs.symlink(vaultToolkit,vaultAlias,process.platform==='win32'?'junction':'dir');
    await assert.rejects(()=>plugin.saveExternalPackagePath('drawing',vaultAlias),/must not overlap the vault or canonical source/,'a symlink into the vault is rejected before saving');
    const externalSource=path.join(tempRoot,'external-project','skills');
    const sourceAlias=path.join(tempRoot,'external-source-link');
    await fs.mkdir(externalSource,{recursive:true});await fs.symlink(externalSource,sourceAlias,process.platform==='win32'?'junction':'dir');
    plugin.settings.roots[0].kind='external';plugin.settings.roots[0].path=externalSource;
    await assert.rejects(()=>plugin.saveExternalPackagePath('drawing',path.dirname(externalSource)),/must not overlap the vault or canonical source/,'a package root containing an external canonical source is rejected before saving');
    await assert.rejects(()=>plugin.saveExternalPackagePath('drawing',sourceAlias),/must not overlap the vault or canonical source/,'a symlink into the canonical source is rejected before saving');
    assert.equal(JSON.parse(await fs.readFile(plugin.packageRegistryPath,'utf8')).packages.drawing,registry.packages.drawing,'rejected symlink paths leave the local registry unchanged');
    plugin.settings.roots[0].kind='vault';plugin.settings.roots[0].path='team/skills';
    fire();await settle();
    plugin.settings.syncManifestPath='configuration/new.json';await plugin.saveSettings();assert.equal(plugin.checksStale,true,'settings changes invalidate immediately');fire();await settle();
    const beforeConfirmationChecks=checks;
    globalThis.fixtureModalConfirm=false;await plugin.repairAllAdapters();assert.equal(plugin.adapterRepairRunning,false,'canceling confirmation releases the repair lock');assert.equal(writes,0,'canceling confirmation never writes runtime files');
    assert(checks>beforeConfirmationChecks,'a fresh read-only check runs before showing the repair confirmation');
    globalThis.fixtureModalConfirm=true;globalThis.fixtureModalOnOpen=()=>app.vault.emit('modify',{path:'team/skills/test.md'});
    await plugin.repairAllAdapters();delete globalThis.fixtureModalOnOpen;
    assert.equal(writes,0,'a source change while confirmation is open cannot authorize a different repair');assert.equal(plugin.checksStale,true);
    globalThis.fixtureModalThrow=true;await plugin.repairAllAdapters();globalThis.fixtureModalThrow=false;assert.equal(plugin.adapterRepairRunning,false,'a confirmation UI failure releases the repair lock');assert.equal(plugin.adapterRepair.output,'fixture modal failure');assert.equal(plugin.latestCheckOutput(),'fixture modal failure','a failed confirmation replaces the previous copied output');
    globalThis.fixtureModalConfirm=true;plugin.syncProvider={...provider,inspectManifest:async()=>{throw new Error('fixture repair failure');}};await plugin.repairAllAdapters();assert.equal(plugin.adapterRepairRunning,false,'an unexpected repair failure releases the repair lock');assert.equal(plugin.adapterRepair.output,'fixture repair failure');assert.equal(plugin.checksStale,true,'an interrupted repair must leave readiness stale');
    diagnostic=await waitForStatus(value=>value.lastRepair?.output==='fixture repair failure');assert.equal(diagnostic.lastRepair.status,'failed');assert.equal(diagnostic.currentCheck.state,'stale');assert.match(diagnostic.currentCheck.reason,/Repair stopped unexpectedly/);
    plugin.syncProvider=provider;fire();await settle();assert.equal(plugin.checksStale,false,'a read-only check restores readiness after repair failure');
    await plugin.repairAllAdapters();assert.equal(plugin.adapterRepairRunning,false,'the repair action works again after failure');assert.equal(plugin.adapterRepair.status,'passed');assert.equal(writes,0,'a clean repair check remains read-only');
    workspaceEvents.emit('active-leaf-change',{view:{getViewType:()=> 'skill-switchboard-view'}});assert.equal(timers.size,1,'opening the view requests a quiet check');fire();await settle();
    plugin.settings.autoScan=true;app.vault.emit('modify',{path:'team/skills/test.md'});assert.equal(timers.size,2,'a change queues one read-only check and one trailing rescan');
    plugin.settings.autoScan=false;await plugin.saveSettings();assert.equal(timers.size,1,'disabling auto-scan cancels its queued rescan and keeps the check');fire();await settle();
    plugin.settings.autoScan=true;const beforeDebouncedScan=vaultScans;app.vault.emit('modify',{path:'team/skills/test.md'});const firstScanTimer=[...timers.keys()].at(-1);
    app.vault.emit('modify',{path:'team/skills/test.md'});assert.equal(timers.size,2,'repeated edits keep one check and one rescan queued');assert.equal(timers.has(firstScanTimer),false,'each edit restarts the scan delay');fire();await settle();for(let i=0;i<100&&vaultScans===beforeDebouncedScan;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(vaultScans,beforeDebouncedScan+1,'a burst of edits performs one index scan, shared with the read-only check');
    plugin.settings.autoScan=false;
    const originalRead=app.vault.read;let releaseOldRead,signalOldRead;const oldReadStarted=new Promise(resolve=>{signalOldRead=resolve;});
    app.vault.read=async file=>{if(file.path==='team/skills/test.md'){signalOldRead();return await new Promise(resolve=>{releaseOldRead=resolve;});}return content;};
    const staleScan=plugin.refreshIndex(false);await oldReadStarted;
    plugin.settings.roots=[{id:'other',kind:'vault',label:'Other',path:'other/skills',enabled:true}];await plugin.saveSettings();assert.equal(timers.size,1,'a root change queues one read-only check, which rescans first');fire();
    for(let i=0;i<100&&plugin.index.skills[0]?.path!=='other/skills/new.md';i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(plugin.index.skills[0]?.path,'other/skills/new.md','root changes refresh the index');releaseOldRead(content);await staleScan;
    assert.equal(plugin.index.skills[0]?.path,'other/skills/new.md','a stale scan cannot overwrite the newer root index');app.vault.read=originalRead;await settle();
    plugin.settings.autoScan=true;app.vault.emit('modify',{path:'other/skills/new.md'});assert.equal(timers.size,2,'a final check and rescan are pending');
    plugin.onunload();assert.equal(timers.size,0,'unload cancels queued checks and scans');assert.equal(writes,0,'background checking never repairs');
    // Actual native engine + plugin lifecycle, using only this isolated temporary vault.
    const automaticVault=path.join(tempRoot,'automatic-vault'),automaticSource=path.join(automaticVault,'skills/drawing/SKILL.md'),automaticTarget=path.join(tempRoot,'automatic-agent');
    await fs.mkdir(path.dirname(automaticSource),{recursive:true});
    const automaticText='---\nname: drawing\ndescription: Draw diagrams.\n---\n# Drawing\nFull instructions.\n';
    await fs.writeFile(automaticSource,automaticText);
    const automaticEvents=eventHub();
    const automaticApp={saved:{language:'en',autoCheck:false,autoScan:false,roots:[{id:'source',kind:'vault',label:'Source',path:'skills',enabled:true}],syncRootId:'source',targets:[{id:'codex',runtime:'codex',mode:'copy',enabled:true,path:automaticTarget,label:'Codex'}]},
        vault:{...automaticEvents,getMarkdownFiles:()=>[{path:'skills/drawing/SKILL.md',name:'SKILL.md'}],read:()=>fs.readFile(automaticSource,'utf8'),adapter:{getBasePath:()=>automaticVault}},workspace:{...eventHub(),layoutReady:true,getLeavesOfType:()=>[],onLayoutReady:fn=>fn()}};
    const makeAutomaticPlugin=()=>{const p=new Plugin(automaticApp);Object.defineProperty(p,'machineSettingsPath',{get:()=>path.join(tempRoot,'automatic-machine/settings.json')});Object.defineProperty(p,'packageRegistryPath',{get:()=>path.join(tempRoot,'automatic-packages.json')});return p;};
    const waitAutomatic=async predicate=>{for(let i=0;i<300&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,5));assert(predicate(),'automatic lifecycle did not settle');};
    automaticPlugin=makeAutomaticPlugin();await automaticPlugin.onload();await automaticPlugin.refreshIndex(false);automaticPlugin.settingTab.refreshTab=()=>{};
    assert.equal(automaticPlugin.settings.autoDistribute,false);
    globalThis.fixtureModalConfirm=false;await automaticPlugin.settingTab.setControlValue('autoDistribute',true);
    assert.equal(automaticPlugin.settings.autoDistribute,false,'canceling opt-in leaves automatic writes disabled');
    globalThis.fixtureModalConfirm=true;await automaticPlugin.settingTab.setControlValue('autoDistribute',true);
    assert.equal(automaticPlugin.settings.autoDistribute,true);assert.equal(automaticPlugin.settings.autoDistributeScope.length,64);
    assert.equal(automaticApp.saved.autoDistribute,undefined);assert.equal(automaticApp.saved.autoDistributeScope,undefined,'authorization is never saved to synced preferences');
    await automaticPlugin.checkAdapters(false);assert.equal(timers.size,0,'a manual read-only check cannot queue automatic writes');
    await assert.rejects(fs.access(path.join(automaticTarget,'drawing/SKILL.md')),{code:'ENOENT'});
    const noticesBeforeAutomatic=globalThis.fixtureNotices;
    await automaticPlugin.checkAdapters(false,true);assert.equal(timers.size,1);assert.equal([...timers.values()][0].delay,2000);fire();
    await waitAutomatic(()=>automaticPlugin.lastRepairSummary?.repair.status==='passed'&&!automaticPlugin.adapterRepairRunning);
    assert.equal(await fs.readFile(path.join(automaticTarget,'drawing/SKILL.md'),'utf8'),automaticText);
    assert.equal(globalThis.fixtureNotices,noticesBeforeAutomatic,'successful background distribution makes no notice');
    automaticPlugin.lastRepairSummary=null;await fs.appendFile(automaticSource,'Changed source.\n');automaticEvents.emit('modify',{path:'skills/drawing/SKILL.md'});
    assert.equal(timers.size,1,'a source change queues one check, which hands drift to automatic distribution');fire();
    await waitAutomatic(()=>!automaticPlugin.adapterCheckRunning&&timers.size===1);fire();
    await waitAutomatic(()=>automaticPlugin.lastRepairSummary?.details[0]?.repair.native?.changedSkills.includes('drawing')&&!automaticPlugin.adapterRepairRunning);
    assert.match(await fs.readFile(path.join(automaticTarget,'drawing/SKILL.md'),'utf8'),/Changed source/);
    automaticPlugin.onunload();automaticPlugin=makeAutomaticPlugin();await automaticPlugin.onload();await automaticPlugin.refreshIndex(false);
    assert.equal(automaticPlugin.settings.autoDistribute,true,'the same machine restores its grant after reload');
    automaticPlugin.settings.targets[0].path=path.join(tempRoot,'new-automatic-agent');await automaticPlugin.saveSettings();
    assert.equal(automaticPlugin.settings.autoDistribute,false,'connection changes revoke authorization');
    assert.equal(JSON.parse(await fs.readFile(automaticPlugin.machineSettingsPath,'utf8')).connections.autoDistribute,false);
    automaticPlugin.settings.targets[0].path=automaticTarget;await automaticPlugin.saveSettings();assert.equal(automaticPlugin.settings.autoDistribute,false,'restoring an old path does not restore its revoked grant');
    fire();await waitAutomatic(()=>!automaticPlugin.adapterCheckRunning);await fs.writeFile(path.join(automaticTarget,'drawing/SKILL.md'),'LOCAL EDIT');
    assert.equal(await automaticPlugin.setAutoDistributionEnabled(true),true);
    await automaticPlugin.checkAdapters(false,true);assert.equal(timers.size,1);automaticPlugin.onunload();assert.equal(timers.size,0);
    assert.equal(await fs.readFile(path.join(automaticTarget,'drawing/SKILL.md'),'utf8'),'LOCAL EDIT','unload cancels pending automatic replacement');

    // Batch 2 lifecycle regressions: unload during repair confirmation, settings serialization, aborted repair status, and symlinked vault auto-discovery.
    {
        const b2Plugin = makeAutomaticPlugin();
        await b2Plugin.onload();
        await b2Plugin.refreshIndex(false);
        const noticesBeforeUnload = globalThis.fixtureNotices;
        globalThis.fixtureModalConfirm = true;
        globalThis.fixtureModalOnOpen = () => b2Plugin.onunload();
        await b2Plugin.repairAllAdapters();
        delete globalThis.fixtureModalOnOpen;
        assert.equal(b2Plugin.adapterRepairRunning, false, 'unload during repair confirmation releases repair lock');
        assert.equal(globalThis.fixtureNotices, noticesBeforeUnload, 'unload during repair confirmation produces no stray notices');
    }
    {
        const b2Plugin = makeAutomaticPlugin();
        await b2Plugin.onload();
        const editedPath = path.join(tempRoot, 'serialized-edit-agent');
        b2Plugin.settings.targets[0].path = editedPath;
        const savePromise = b2Plugin.saveSettings();
        const externalPromise = b2Plugin.onExternalSettingsChange();
        await Promise.all([savePromise, externalPromise]);
        assert.equal(b2Plugin.settings.targets[0].path, editedPath, 'concurrent external settings reload waits for in-flight saveSettings and preserves local edits');
        b2Plugin.settings.targets[0].path = automaticTarget;
        await b2Plugin.saveSettings();
        b2Plugin.onunload();
    }
    {
        const b2Plugin = makeAutomaticPlugin();
        await b2Plugin.onload();
        let inspectCalls = 0;
        const realProvider = b2Plugin.syncProvider;
        b2Plugin.syncProvider = {
            id: realProvider.id,
            inspectManifest: async (v) => {
                inspectCalls++;
                if (inspectCalls === 1) return realProvider.inspectManifest(v);
                return { status: 'failed', output: '[manifest] FAIL\nsimulated mid-repair abort', exitCode: 1, snapshot: null };
            },
            checkRuntime: (...args) => realProvider.checkRuntime(...args),
            repairRuntime: (...args) => realProvider.repairRuntime(...args),
        };
        globalThis.fixtureModalConfirm = true;
        await b2Plugin.repairAllAdapters();
        assert.equal(b2Plugin.adapterRepairRunning, false);
        assert.equal(b2Plugin.lastRepairSummary?.aborted, true);
        assert.equal(b2Plugin.checksStale, true, 'aborted repair leaves checks stale instead of marking empty targets fresh');
        b2Plugin.onunload();
    }
    if (process.platform !== 'win32') {
        const realVaultDir = path.join(tempRoot, 'real-symlink-vault');
        const linkVaultDir = path.join(tempRoot, 'link-symlink-vault');
        const nestedSkill = path.join(realVaultDir, 'notes', 'skills', 'nested-one', 'SKILL.md');
        await fs.mkdir(path.dirname(nestedSkill), { recursive: true });
        await fs.writeFile(nestedSkill, '---\nname: nested-one\ndescription: Nested in symlinked vault.\n---\n# Nested\n');
        await fs.symlink(realVaultDir, linkVaultDir, 'dir');
        const symApp = {
            saved: { roots: [{ id: 'vault-skills', label: 'Vault skills', path: 'skills', kind: 'vault', enabled: true }], syncRootId: 'vault-skills', targets: [] },
            vault: {
                ...eventHub(),
                getMarkdownFiles: () => [{ path: 'notes/skills/nested-one/SKILL.md', name: 'SKILL.md' }],
                read: () => fs.readFile(nestedSkill, 'utf8'),
                adapter: { getBasePath: () => linkVaultDir },
            },
            workspace: { ...eventHub(), layoutReady: true, getLeavesOfType: () => [], onLayoutReady: fn => fn() },
        };
        const symPlugin = new Plugin(symApp);
        Object.defineProperty(symPlugin, 'machineSettingsPath', { get: () => path.join(tempRoot, 'sym-machine/settings.json') });
        await symPlugin.onload();
        await symPlugin.refreshIndex(false);
        assert.deepEqual(symPlugin.index.skills.map(s => s.name), ['nested-one'], 'auto-discovered root resolves clean relative path inside a symlinked vault');
        symPlugin.onunload();
    }

    console.log('Lifecycle checks passed: malformed settings recovery, settings privacy, real-path package confinement, quiet checks, stale-result rejection, trailing scan debounce, scan coalescing, root-change refresh, the Obsidian interface language, where the view opens, stale-scan rejection, repair confirmation and recovery, read-only recheck, and timer cleanup.');
    console.log('Automatic lifecycle passed: cancel/consent, local persistence, manual-check read-only boundary, stable automatic copies, quiet success, source-change scheduling, path revocation, unload cancellation, settings serialization, aborted repair staleness, and symlinked vault discovery.');
}finally{
    plugin?.onunload();automaticPlugin?.onunload();timers.clear();
    const statusWrites=globalThis.window?.[Symbol.for('ouatis.skill-switchboard.status-write-queues')];
    while(statusWrites?.size)await Promise.allSettled([...statusWrites.values()]);
    globalThis.window=previousWindow;delete globalThis.fixtureNotices;delete globalThis.fixtureModalConfirm;delete globalThis.fixtureModalThrow;
    globalThis.document=previousDocument;
    assert.equal(path.dirname(await fs.realpath(tempRoot)),await fs.realpath(os.tmpdir()));assert(path.basename(tempRoot).startsWith('skill-switchboard-lifecycle-'));
    await fs.rm(tempRoot,{recursive:true,force:true});
}

// Load the real extension entry, including its lazy UI and built-in director.
// Only the TT modules are stubbed. No user profile, real TT, or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {EventEmitter} from 'node:events';
import {readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {Window} from 'happy-dom';
import {connectionFixture} from './connection-fixture.mjs';

const base=new URL('../',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',base),'utf8'));
const on='ttWorkbench:bridge:v1',mode='ttWorkbench:bridge:mode:v1';
const imported=new Set();
const targetPath='/scripts/tauritavern/agent/model-target-llm-connection.js';
const modules=new Map([
    [targetPath,'export * from "'+new URL('./connection-fixture.mjs',import.meta.url).href+'";'],
    ['/script.js','export const isGenerating=()=>false;'],
    ['/scripts/extensions.js','export const extensionNames=[];'],
    ['/scripts/openai.js','export function createGenerationParameters(){throw Error("unexpected generation");}'],
    ['/scripts/world-info.js','export const selected_world_info=[];'],
    ['/scripts/power-user.js','export function applyGlobalTheme(){throw Error("unexpected theme change");}'],
]);
const hooks=registerHooks({resolve(id,ctx,next) {
    if(!modules.has(id)) return next(id,ctx);
    imported.add(id);
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(modules.get(id))};
}});
test.after(()=>hooks.deregister());

let launchId=0;
async function until(get) {
    const signal=AbortSignal.timeout(4000);
    for(;;) {
        const value=get();
        if(value) return value;
        await wait(5,undefined,{signal});
    }
}
async function launch(t,initial={}) {
    const win=new Window({url:'https://tauri.localhost/',settings:{
        disableCSSFileLoading:true,disableJavaScriptFileLoading:true,handleDisabledFileLoadingAsSuccess:true,
    }});
    const requests=[],tools=new Map(),events=new EventEmitter();
    const fetch=async url=>{
        const name=new URL(url).pathname.split('/').at(-1);
        requests.push(name);
        if(name==='runtime.link.json') return Response.json({});
        throw Error('unexpected request');
    };
    const globals={window:win,document:win.document,localStorage:win.localStorage,
        MutationObserver:win.MutationObserver,Event:win.Event,fetch};
    const restore=Object.keys(globals).map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]);
    for(const [name,value] of Object.entries(globals))
        Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
    let disposed=false;
    async function close() {
        if(disposed) return;
        disposed=true;
        win.dispatchEvent(new win.Event('pagehide'));
        await win.happyDOM.close();
        for(const [name,old] of restore) {
            if(old) Object.defineProperty(globalThis,name,old);
            else delete globalThis[name];
        }
    }
    t.after(close);
    for(const [key,value] of Object.entries(initial)) win.localStorage.setItem(key,value);
    document.body.innerHTML='<div id="extensionsMenu"></div><div id="extensions_settings2"></div><textarea id="send_textarea"></textarea>';
    const ctx={eventSource:events,eventTypes:{CHAT_CHANGED:'CHAT_CHANGED',CHAT_LOADED:'CHAT_LOADED'},
        characterId:0,characters:[{avatar:'test.png'}],chatId:'room',chat:[]};
    win.SillyTavern={getContext:()=>ctx};
    win.__TAURITAVERN__={ready:Promise.resolve(),api:{agent:{tools:{register:({name},run)=>tools.set(name,run)}}}};
    const status=()=>tools.get('tt_status')({},{target:{kind:'session'},signal:new AbortController().signal});
    await import(new URL(manifest.js+'?test='+ ++launchId,base));
    const entry=await until(()=>document.getElementById('tt-workbench-launch'));
    assert.equal(entry.parentElement.id,'extensionsMenu');
    assert(document.getElementById('tt-workbench-settings'));
    assert.equal(document.getElementById('tt-workbench'),null);
    assert.equal(document.getElementById('yd-story-director'),null);
    entry.click();
    const shadow=await until(()=>{
        const root=document.getElementById('tt-workbench')?.shadowRoot;
        return root?.querySelector('nav button') && root;
    });
    const go=name=>shadow.querySelector('nav button[aria-label="'+name+'"]').onclick();
    return {status,go,shadow,requests,close,events,tools,ctx};
}

test('安装包入口：没有独立导演与原生助手模型，仍可从魔杖打开内置版并保留草稿',async t=>{
    assert.match(await readFile(new URL(manifest.css,base),'utf8'),/#tt-workbench > #yd-story-director/);
    const page=await launch(t);
    const before=await page.status();
    assert.equal(before.version,manifest.version);
    assert.equal(before.bridgeMode,'off');
    assert.equal(before.director.loaded,false);
    assert.equal(imported.has('/scripts/openai.js'),false);
    await page.go('故事导演');
    const panel=document.getElementById('yd-story-director');
    assert(panel,'missing director');
    assert.equal(panel.dataset.twBundled,'true');
    assert.equal(panel.hidden,false);
    assert.deepEqual([...panel.querySelectorAll('[data-tab]')].map(b=>b.textContent),['商量剧情','编排与代写','导演设置']);
    assert.deepEqual((await page.status()).director,{source:'builtin',loaded:true,embedded:true,busy:false});
    assert.deepEqual(imported,new Set(['/scripts/extensions.js','/script.js','/scripts/world-info.js']));
    panel.querySelector('[data-tab=talk]').click();
    const note=panel.querySelector('[data-d=note]');
    note.value='虚拟草稿';note.dispatchEvent(new Event('input',{bubbles:true}));
    await page.go('诊断');
    assert.equal((await page.status()).director.embedded,false);
    await page.go('故事导演');
    assert.equal(document.getElementById('yd-story-director'),panel);
    assert.equal(note.value,'虚拟草稿');
    assert.deepEqual(page.requests,[]);
    await page.close();
    assert.equal(page.events.listenerCount('CHAT_CHANGED'),0);
});

test('正式入口：导演和助手进入同一连接管理页，脚本不能确认切换，原生设置不重复开关',async t=>{
    const page=await launch(t),f=connectionFixture();
    const api=window.__TAURITAVERN__.api;
    api.agent.sessions=f.api.agent.sessions;
    api.llmConnections=f.api.llmConnections;
    Object.assign(page.ctx,f.ctx);
    const toggle=document.createElement('div');
    toggle.id='sys-settings-button';
    toggle.innerHTML='<div class="drawer-toggle"></div><div id="rm_api_block"></div>';
    document.body.append(toggle);
    let opens=0;
    toggle.firstElementChild.onclick=()=>{opens++;toggle.lastElementChild.classList.add('openDrawer');};
    await page.go('故事导演');
    const director=document.getElementById('yd-story-director');
    await until(()=>director.querySelector('[data-d=connectionInfo]').textContent.includes('目标甲'));
    assert(imported.has(targetPath));
    assert.equal(director.querySelector('input[type=password],input[type=url],[data-d=fetch],[data-d=mode]'),null);
    director.querySelector('[data-tab=setup]').click();
    await director.querySelector('[data-d=manage]').onclick();
    const byLabel=label=>page.shadow.querySelector('button[aria-label="'+label+'"]');
    const panel=page.shadow.querySelector('.connection-panel');
    assert.equal(panel.dataset.ttSensitive,'true');
    assert.equal(director.hidden,true);
    assert.doesNotMatch(panel.innerHTML,/reference-A|fixture.invalid|model-target-|type="password"/);
    const select=panel.querySelector('select');
    assert.equal(select.value,'0');
    select.value='1';select.dispatchEvent(new Event('change'));
    const pending=byLabel('应用模型目标').onclick();
    const dialog=page.shadow.querySelector('dialog');
    assert(dialog.open);
    assert.match(dialog.textContent,/目标乙.*model-B.*所有原生助手会话.*内置故事导演/);
    dialog.querySelector('.primary').click();
    assert(dialog.open);
    dialog.querySelector('.actions button').click();
    await pending;
    byLabel('酒馆 API 设置').click();
    assert.equal(opens,1);
    assert(page.shadow.querySelector('.frame').hidden);
    document.getElementById('tt-workbench-launch').click();
    await until(()=>page.shadow.querySelector('.connection-panel')!==panel && byLabel('酒馆 API 设置'));
    byLabel('酒馆 API 设置').click();
    assert.equal(opens,1);
    await page.go('助手');
    await byLabel('助手配置').onclick();
    assert.match(page.shadow.querySelector('.connection-panel').textContent,/助手当前使用：目标甲/);
    assert.deepEqual(f.saves,[]);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(page.requests,[]);
});

test('升级与冷启动：保留原档位，切回只读也会保存，关闭后重启不联网；弹窗不能用脚本确认',async t=>{
    const first=await launch(t,{[on]:'on',[mode]:'full'});
    await first.go('调试桥');
    assert.equal(localStorage.getItem(mode),'full');
    assert.equal(first.shadow.querySelectorAll('.capability').length,25);
    assert(first.requests.length && first.requests.every(name=>name==='runtime.link.json'));
    const saved={[on]:localStorage.getItem(on),[mode]:localStorage.getItem(mode)};
    await first.close();
    const second=await launch(t,saved);
    assert.equal((await second.status()).bridgeMode,'full');
    assert.equal((await second.status()).rememberedMode,'full');
    assert(second.requests.every(name=>name==='runtime.link.json'));
    await second.go('调试桥');
    const click=label=>second.shadow.querySelector('button[aria-label="'+label+'"]').onclick();
    await click('只读');
    assert.equal(localStorage.getItem(mode),'read');
    assert.equal(second.shadow.querySelectorAll('.capability').length,7);
    const switching=click('调试');
    const dialog=second.shadow.querySelector('dialog');
    assert(dialog.open);
    assert.match(dialog.textContent,/确认并记住/);
    dialog.querySelector('.danger').click();
    assert(dialog.open);
    dialog.querySelector('.actions button').click();
    await switching;
    assert.equal(localStorage.getItem(mode),'read');
    await click('关闭调试桥');
    assert.equal(localStorage.getItem(on),null);
    assert.equal(localStorage.getItem(mode),'read');
    assert.equal((await second.status()).bridgeMode,'off');
    await second.close();
    const third=await launch(t,{[mode]:'full'});
    await third.go('调试桥');
    assert.equal((await third.status()).bridgeMode,'off');
    assert.deepEqual(third.requests,[]);
    assert.match(third.shadow.querySelector('.pane').textContent,/下次手动开启时使用「完整控制」/);
    const open=third.shadow.querySelector('button[aria-label="开启本机调试桥"]').onclick();
    const confirm=third.shadow.querySelector('dialog');
    assert.match(confirm.textContent,/以「完整控制」开启/);
    confirm.querySelector('.actions button').click();
    await open;
    assert.equal((await third.status()).bridgeMode,'off');
    assert.equal(localStorage.getItem(on),null);
});

test('助手通过正式入口收到相同的 17 项工具；收起面板仍能预览、拒绝和撤回目录请求',async t=>{
    const {tools,shadow,ctx,requests,status}=await launch(t);
    ctx.characters[0].name='<img alt="book">海港';
    ctx.characters[0].description='private full card';
    const call=(name,cancel=new AbortController())=>tools.get(name)({},{
        target:{kind:'session'},runId:'fixture-run',signal:cancel.signal,
    });
    assert.deepEqual((await call('tt_workspace')).session,{registered:17,failed:[]});
    assert(imported.has('/scripts/power-user.js'));
    shadow.querySelector('button[aria-label="收起工作台"]').click();
    assert(shadow.querySelector('.frame').hidden);
    const dialog=shadow.querySelector('dialog');
    const result=assert.rejects(call('tt_characters'),/取消/);
    await until(()=>dialog.open);
    assert.match(dialog.textContent,/应用内助手/);
    assert.match(dialog.textContent,/仅发送这一页/);
    assert.doesNotMatch(dialog.textContent,/private full card/);
    assert.equal(dialog.querySelector('img'),null);
    assert.equal(JSON.parse(dialog.querySelector('pre').textContent).items[0].name,ctx.characters[0].name);
    assert((await status()).bridgeBusy);
    await assert.rejects(call('tt_characters'),/正在确认/);
    dialog.querySelector('.danger').click();
    assert(dialog.open);
    dialog.querySelector('.actions button').click();
    await result;
    assert.equal(dialog.textContent,'');
    const cancel=new AbortController();
    const cancelled=assert.rejects(call('tt_characters',cancel),/取消/);
    await until(()=>dialog.open);
    cancel.abort();
    await cancelled;
    assert.equal(dialog.open,false);
    assert.equal((await status()).bridgeBusy,false);
    assert.deepEqual(requests,[]);
});

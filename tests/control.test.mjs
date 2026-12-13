import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { checkBridgeTool, captureSetter, BRIDGE_TOOLS } from '../bridge/contract.js';
import { createDiagnostics } from '../diagnostics.js';
import { ID } from '../catalog.js';

const id='third-party/ST-BaiBai-Book';
const toggle={id,enabled:false};
const setting={id,field:'keepRecent',value:7};
const fail=code=>error=>error.code===code;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function make(t,mode='debug') {
    const control={mode,busy:false,accept:()=>true,verify:()=>{},writes:0,saves:0,enabled:true,prompts:[]};
    const ctx={characterId:0,chatId:'story',name1:'user',name2:'role',chat:[],mainApi:'local-test',
        eventSource:new EventEmitter(),eventTypes:{SETTINGS_UPDATED:'saved',CHAT_CHANGED:'chat',MESSAGE_EDITED:'edit'}};
    const secret='private-value';
    const settings={baibai_book:{autoSummaryEnabled:true,keepRecent:4,ui:{showTopBar:false},apiKey:secret,
        channels:[{token:secret}],prompts:{system:secret}}};
    const extensions={
        extension_settings:settings,extensionNames:[id,ID],extensionTypes:{[id]:'local',[ID]:'local'},
        findExtension:name=>({name,enabled:control.enabled}),
        getExtensionManifest:()=>({display_name:'Book',version:'1.3',js:'index.js'}),
        enableExtension:async()=>{throw Error('unexpected');},
        disableExtension:async(name,reload)=>{
            assert.deepEqual([name,reload],[id,false]);
            control.writes++;control.enabled=false;ctx.eventSource.emit('saved');
        },
    };
    const api={dev:{}};
    const host={saveSettings:async()=>{control.saves++;return true;}};
    const app=createDiagnostics({context:()=>ctx,api,host,extensions,busy:()=>control.busy,
        getMode:()=>control.mode,approve:item=>{control.prompts.push(item);return control.accept(item);}});
    t.after(app.dispose);
    const run=(name,args={},meta={})=>app.execute(name,args,{source:'codex',beforeCommit:control.verify,...meta});
    return {run,host,api,app,control,ctx,settings};
}
function composer(t) {
    const old=globalThis.document;
    const input={value:''},file={files:[]};
    globalThis.document={getElementById:key=>key==='send_textarea'?input:key==='file_form_input'?file:null,
        querySelector:()=>null};
    t.after(()=>{if(old===undefined)delete globalThis.document;else globalThis.document=old;});
    return {input,file};
}

test('只读/调试/完整权限由本机窗口决定，不接受请求伪造；桥专属工具不开放给内置助手',async t=>{
    const {run,control,app}=make(t,'read');
    for(const [mode,count] of [['read',7],['debug',13],['full',25]]) {
        control.mode=mode;
        const state=await run('tt_status');
        assert.equal(state.bridgeMode,mode);
        assert.equal(state.availableTools.length,count);
        assert.equal(state.availableTools.includes('tt_toggle_plugin'),mode!=='read');
        assert.equal(state.availableTools.includes('tt_chat_send'),mode==='full');
        assert.equal(state.availableTools.includes('tt_workspace'),mode!=='read');
        assert.equal(state.availableTools.includes('tt_characters'),mode==='full');
    }
    control.mode='read';
    for(const tool of BRIDGE_TOOLS.filter(t=>t.mode!=='read')) {
        await assert.rejects(run(tool.name,{mode:'full',allowWrite:true},{mode:'full'}),fail(tool.mode));
    }
    control.mode='debug';
    await assert.rejects(run('tt_chat_send',{text:'hi'}),fail('full'));
    await assert.rejects(app.execute('tt_log_details',{}, {source:'agent',target:{kind:'session'}}),/不支持/);
    await assert.rejects(app.execute('tt_toggle_plugin',toggle,{source:'codex'}),fail('denied'));
    assert.equal(control.prompts.length,0);
});

test('调试模式真实启停路径：不允许自身、确认一次、保存验证、相同值不重复执行',async t=>{
    const {run,control}=make(t);
    await assert.rejects(run('tt_toggle_plugin',{id:ID,enabled:false}),/工作台自身/);
    assert.equal(control.prompts.length,0);
    const result=await run('tt_toggle_plugin',toggle);
    assert.equal(result.changed,true);
    assert.equal(result.reloadRequired,true);
    assert.equal((await run('tt_toggle_plugin',toggle)).changed,false);
    assert.equal(control.prompts.length,1);
    assert.equal(control.writes,1);
});

test('只有固有、合法的标量配置可以查看和写入，不能探测任意字段或原型',async t=>{
    const {run,control,settings}=make(t);
    const result=await run('tt_plugin_settings');
    assert(!JSON.stringify(result).includes('private-value'));
    assert.deepEqual(result.plugins[0].fields.map(f=>f.field).sort(),['autoSummaryEnabled','keepRecent','ui.showTopBar']);
    for(const item of [{field:'apiKey',value:'x'},{field:'constructor'},{field:'__proto__.foo'},
        {field:'ui.constructor'},{field:'ui.abc'},{id:ID},{value:'4'},{value:4.5},{value:101},
        {value:{}},{value:null},{field:'autoSummaryEnabled',value:0}])
        await assert.rejects(run('tt_set_plugin_setting',{...setting,...item}));
    assert.equal(control.prompts.length,0);
    const r=await run('tt_set_plugin_setting',setting);
    assert.equal(r.previous,4);
    assert.equal(r.reloadRequired,true);
    assert.equal(settings.baibai_book.keepRecent,7);
    assert.match(control.prompts[0].detail,/4 → 7/);
    await run('tt_set_plugin_setting',{id,field:'ui.showTopBar',value:true});
    assert.equal(settings.baibai_book.ui.showTopBar,true);
    assert.equal(settings.baibai_book.apiKey,'private-value');
    assert.equal(control.saves,2);
});

test('写入前重新核对权限、连接及配置目标，拒绝、并发、切换和撤权均不起作用',async t=>{
    const {run,control,settings}=make(t);
    const change=()=>run('tt_set_plugin_setting',setting);
    control.accept=()=>false;
    await assert.rejects(change(),fail('denied'));
    control.accept=()=>{control.mode='read';return true;};
    await assert.rejects(change(),fail('debug'));
    control.mode='debug';
    control.accept=()=>{settings.baibai_book={...settings.baibai_book};return true;};
    await assert.rejects(change(),fail('stale'));
    const response=Promise.withResolvers();
    control.accept=()=>response.promise;
    const pending=change();
    await assert.rejects(run('tt_toggle_plugin',toggle),fail('busy'));
    response.resolve(false);
    await assert.rejects(pending,fail('denied'));
    control.accept=()=>true;
    control.verify=()=>{settings.baibai_book.keepRecent=6;};
    await assert.rejects(change(),fail('stale'));
    assert.equal(settings.baibai_book.keepRecent,6);
    assert.equal(control.saves,0);
    assert.equal(control.writes,0);
});

test('保存失败只恢复本次未确认的内存改动，不覆盖并发新值或泄漏异常',async t=>{
    const {run,host,settings}=make(t);
    host.saveSettings=async()=>false;
    await assert.rejects(run('tt_set_plugin_setting',setting),fail('unknown'));
    assert.equal(settings.baibai_book.keepRecent,4);
    host.saveSettings=async()=>{settings.baibai_book.keepRecent=9;throw Error('private');};
    await assert.rejects(run('tt_set_plugin_setting',setting),e=>e.code==='unknown' && !e.message.includes('private'));
    assert.equal(settings.baibai_book.keepRecent,9);
});

test('告警文本仅在明确同意后返回，预览与发送内容完全一致，不返回凭据和地址',async t=>{
    const {run,control,api}=make(t);
    api.dev.frontendLogs={list:()=>[
        {level:'warn',timestampMs:10,message:'TypeError at https://private.invalid/?loc=1',target:'private'},
        {level:'error',timestampMs:11,message:'Authorization: Bearer private'},
        {level:'info',timestampMs:12,message:'private'},
    ]};
    api.dev.backendLogs={tail:()=>[{level:'ERROR',timestampMs:13,message:'x-api-key: private'}]};
    control.accept=()=>false;
    await assert.rejects(run('tt_log_details'),fail('denied'));
    control.accept=()=>true;
    const data=await run('tt_log_details');
    assert.equal(data.entries.length,3);
    assert.doesNotMatch(JSON.stringify(data),/private/);
    assert.match(JSON.stringify(data),/TypeError/);
    assert.deepEqual(JSON.parse(control.prompts.at(-1).preview),data);
    assert.doesNotMatch(JSON.stringify(await run('tt_events')),/private|TypeError/);
});

test('模型测试立即返回任务，避免重复扣费；状态及诊断事件不含正文',async t=>{
    const {ctx,control,run}=make(t);
    const reply=Promise.withResolvers();
    const calls=[];
    ctx.generateRaw=params=>{calls.push(params);return reply.promise;};
    const result=await run('tt_test_generation',{prompt:'a private prompt'});
    assert.equal(result.job.state,'running');
    assert.equal(calls[0].responseLength,64);
    assert.equal(control.prompts[0].preview,'a private prompt');
    assert.equal((await run('tt_status')).lastJob.id,result.job.id);
    assert.equal((await run('tt_status')).bridgeBusy,true);
    await assert.rejects(run('tt_test_generation'),fail('busy'));
    await assert.rejects(run('tt_toggle_plugin',toggle),fail('busy'));
    assert.equal(calls.length,1);
    reply.resolve('private answer');
    await tick();
    const state=await run('tt_status');
    assert.equal(state.lastJob.state,'succeeded');
    assert.equal(state.bridgeBusy,false);
    assert.equal(state.lastJob.matchesOK,false);
    assert.doesNotMatch(JSON.stringify([state,await run('tt_events')]),/private/);
    assert.deepEqual(ctx.chat,[]);
});

test('单聊片段排除系统及额外字段，确认期间换聊天或编辑会拒绝发送旧内容',async t=>{
    const {run,ctx,control}=make(t,'full');
    ctx.chat.push({is_system:true,mes:'sys-private'},{is_user:true,mes:'abc',extra:{reasoning:'private'}},
        {mes:'response',name:'name-private'});
    const view=await run('tt_chat_read',{limit:3});
    assert.equal(view.messages.length,2);
    assert.doesNotMatch(JSON.stringify(view),/private/);
    assert.deepEqual(JSON.parse(control.prompts.at(-1).preview),view);
    control.accept=()=>{ctx.chat.at(-1).mes='changed';return true;};
    await assert.rejects(run('tt_chat_read'),fail('stale'));
    control.accept=()=>{ctx.chatId='changed';return true;};
    await assert.rejects(run('tt_chat_read'),fail('stale'));
    ctx.groupId='g';
    await assert.rejects(run('tt_chat_read'),fail('noChat'));
});

test('不代发草稿、附件或命令；只发送预览过的文本到同一单聊，拒绝后不写入',async t=>{
    const {run,ctx,host,control}=make(t,'full');
    const {input,file}=composer(t);
    let count=0;
    host.sendMessageAsUser=async mes=>{count++;ctx.chat.push({is_user:true,mes});};
    host.sendTextareaMessage=async()=>{
        count++;ctx.chat.push({is_user:true,mes:input.value},{mes:'reply'});input.value='';
    };
    const send=()=>run('tt_chat_send',{text:'hello',generate:true});
    for(const text of ['  /send', 'ok\n /cmd','{{user}}','<% hi %>',' '.repeat(5),'a'.repeat(2001)])
        await assert.rejects(run('tt_chat_send',{text}),fail('invalid'));
    input.value='draft';
    await assert.rejects(send(),fail('draft'));
    assert.equal(input.value,'draft');
    input.value='';
    file.files.push({});
    await assert.rejects(send(),fail('draft'));
    file.files.length=0;
    control.accept=()=>false;
    await assert.rejects(send(),fail('denied'));
    control.accept=()=>{input.value='new draft';return true;};
    await assert.rejects(send(),fail('draft'));
    input.value='';
    control.accept=()=>{ctx.eventSource.emit('chat');return true;};
    await assert.rejects(send(),fail('stale'));
    assert.equal(count,0);
    control.accept=item=>item.preview==='hello';
    await send();
    await tick();
    assert.equal((await run('tt_status')).lastJob.replyObserved,true);
    await run('tt_chat_send',{text:'hello'});
    await tick();
    assert.equal((await run('tt_status')).lastJob.replyObserved,false);
    assert.equal(count,2);
    assert.equal(ctx.chat.length,3);
    assert.doesNotMatch(JSON.stringify(await run('tt_events')),/hello|draft/);
});

test('完整模式操作有界的原生接口、复核持久开关并执行多步脚本，不能跳转到任意方法或嵌套写入',async t=>{
    const {run,api,control}=make(t,'full');
    let enabled=false;
    api.dev.frontendLogs={getConsoleCaptureEnabled:async()=>enabled,setConsoleCaptureEnabled:async value=>{enabled=value;}};
    api.chat={current:{windowInfo:async()=>({chatKind:'character',totalCount:8,windowLength:8,windowStartIndex:0,
        chatRef:'private'})}};
    for(const method of ['app.evaluate','constructor','__proto__.polluted','dev.llmApiLogs.getRaw'])
        await assert.rejects(run('tt_native',{method}),fail('invalid'));
    await assert.rejects(run('tt_native',{method:captureSetter}),fail('invalid'));
    await assert.rejects(run('tt_native',{method:'chat.current.windowInfo',enabled:true}),fail('invalid'));
    for(const script of ['wait 4001','wait 3000\nwait 3000','native '+captureSetter,'tt_chat_read','tt_toggle_plugin',
        'eval(1)','tt_status\n'.repeat(13),'tt_run_script','tt_status arg','tt_plugin_settings'])
        assert.throws(()=>checkBridgeTool('tt_run_script',{script},'full'));
    assert.equal(control.prompts.length,0);
    assert.deepEqual(await run('tt_native',{method:captureSetter,enabled:true}),{enabled:true,changed:true});
    assert.equal(enabled,true);
    const script='tt_status\nwait 1\nnative chat.current.windowInfo\nnative dev.frontendLogs.getConsoleCaptureEnabled\ntt_events';
    const result=await run('tt_run_script',{script});
    assert.equal(result.samples.length,4);
    assert.equal(result.samples[1].data.totalCount,8);
    assert.equal(result.samples[2].data.enabled,true);
    assert.doesNotMatch(JSON.stringify(result),/private/);
    assert.equal(control.prompts[1].preview,script);
    assert.equal(control.prompts.length,2);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ID, registerTools } from '../catalog.js';
import { createDiagnostics } from '../diagnostics.js';

const id='third-party/示例', ui={source:'ui'}, codex={source:'codex'};
const agent={source:'agent',runId:'demo',target:{kind:'session',sessionId:'test'}};
const toggle={id,enabled:false};
function fixture(overrides={}) {
    const writes=[], off=new Set(), eventSource=new EventEmitter();
    const context={eventSource,eventTypes:{MESSAGE_RECEIVED:'reply',SETTINGS_UPDATED:'saved'},chatId:'fake',
        chat:[{is_system:true},{mes:'私人正文'},{is_user:true}]};
    const plugin={display_name:'演示',version:'1.0.2',js:['index.js'],css:'style.css',dependencies:['addon'],requires:['tts']};
    const extensions={
        extensionNames:[id,ID,'addon'],extensionTypes:{[id]:'local',[ID]:'global',addon:'system'},modules:[],
        findExtension(name){return this.extensionNames.includes(name)?{name,enabled:!off.has(name)}:null;},
        getExtensionManifest:()=>plugin,
        async enableExtension(name,reload){writes.push({name,reload});off.delete(name);eventSource.emit('saved');},
        async disableExtension(name,reload){writes.push({name,reload});off.add(name);eventSource.emit('saved');},
    };
    const diagnostics=createDiagnostics({context:()=>context,busy:()=>false,approve:()=>false,api:{},extensions,...overrides});
    return {diagnostics,exec:diagnostics.execute,writes,off,context,plugin,extensions};
}
function stubGlobal(t,key,value) {
    const saved=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>saved?Object.defineProperty(globalThis,key,saved):delete globalThis[key]);
}

test('清单将已发现、开关状态、脚本加载标志和依赖分开统计',async t=>{
    const assets={'third-party___-js':{dataset:{tauritavernLoaded:'true'}}};
    stubGlobal(t,'document',{getElementById:key=>assets[key]});
    const {exec,off,extensions}=fixture();
    off.add('addon');
    const list=await exec('tt_plugins',{},codex);
    assert.equal(list.total,2);
    assert.equal(list.enabled,2);
    assert.equal(list.plugins[1].canToggle,false);
    const inspect=()=>exec('tt_inspect',{id},ui);
    const initial=await inspect();
    assert.equal(initial.enabled,true);
    assert.equal(initial.entry,false);
    assert.match(initial.issues.join(' '),/依赖未启用.*缺少 Extras.*CSS/);
    off.delete('addon');
    extensions.modules.push('tts');
    assets['third-party___-css']={dataset:{tauritavernLoaded:'true'}};
    const complete=await inspect();
    assert.equal(complete.entry,true);
    assert.deepEqual(complete.issues,[]);
    await assert.rejects(()=>exec('tt_inspect',{id:'addon'},ui),/第三方/);
    await assert.rejects(()=>exec('tt_inspect',{id,url:'ignored'},codex),/参数不匹配/);
});

test('事件只采集已知名称，不记录参数；最近 100 条，释放后解除监听',async()=>{
    const {context,exec,diagnostics}=fixture();
    for(let i=0;i<110;i++) context.eventSource.emit('reply',{message:'私人正文'});
    diagnostics.record('私人正文');
    diagnostics.record('bridge_connected','不允许的来源');
    const {events}=await exec('tt_events',{},codex);
    assert.equal(events.length,100);
    assert.equal(events[0].name,'MESSAGE_RECEIVED');
    assert.doesNotMatch(JSON.stringify(events),/私人正文|不允许的来源/);
    diagnostics.dispose();
    assert.equal(context.eventSource.listenerCount('reply'),0);
    await assert.rejects(()=>exec('tt_status',{},ui),/取消/);
});

test('缺少 Agent 仍能诊断，日志只返回错误类别、固定文件名、已知插件与行列',async()=>{
    const entry={timestampMs:10,level:'error',message:'TypeError at /scripts/extensions/'+id+'/index.js?part=private:35:6'};
    const {exec}=fixture({api:{dev:{
        frontendLogs:{list:()=>[entry,{...entry,timestampMs:20},{level:'debug',message:'private'},
            {level:'warn',target:'3p:'+encodeURIComponent('示例'),message:'https://private.invalid/D:/secret/private.js:22:18'}]},
        backendLogs:{tail:()=>{throw Error('private');}},
    }}});
    const status=await exec('tt_status',{},codex);
    assert.ok(status.missing.includes('sessions'));
    const report=await exec('tt_logs',{},codex);
    assert.deepEqual(report.unavailable,['backend']);
    assert.equal(report.groups.length,2);
    assert.deepEqual(report.groups[0],{source:'frontend',level:'error',category:'TypeError',
        plugin:id,file:'index.js',line:35,column:6,count:2,at:20});
    assert.equal(report.groups[1].file,null);
    assert.equal(report.groups[1].plugin,id);
    assert.doesNotMatch(JSON.stringify(report),/private|secret|https|part=/);
});

test('模型统计只读索引，不读地址和请求内容，不向桥传递宿主错误正文',async()=>{
    const index=[{ok:true,durationMs:40,stream:true,timestampMs:1, get endpoint(){throw Error('private');}},
        {ok:false,durationMs:60,stream:false,timestampMs:3,model:'private',source:'private'}];
    const llmApiLogs={index:()=>index};
    const {exec}=fixture({api:{dev:{llmApiLogs}}});
    const result=await exec('tt_requests',{},codex);
    assert.deepEqual(result,{total:2,failed:1,averageMs:50,requests:[
        {ok:false,durationMs:60,stream:false,at:3},{ok:true,durationMs:40,stream:true,at:1},
    ]});
    llmApiLogs.index=()=>Promise.reject(new Error('private'));
    await assert.rejects(()=>exec('tt_requests',{},codex),error=>!error.message.includes('private'));
});

test('柏宝书只在显式调用时读取完整覆盖统计；不返回正文，切换聊天后拒绝旧结果',async t=>{
    const calls=[];
    let returnedId='fake';
    stubGlobal(t,'STBaiBaiBook',{apiVersion:1,getHistory(args){
        calls.push(args);
        return {apiVersion:1,before:3,chat:{id:returnedId,groupId:null,length:3},
            nodes:[{text:'私人摘要'}],text:'私人摘要',coverage:{complete:false,missingAiFloors:[2]}};
    }});
    const worldInfo={getLastActivation:async()=>({entries:[{displayName:'私人设定'}]})};
    const {exec,context}=fixture({api:{worldInfo}});
    assert.equal((await exec('tt_status',{},ui)).capabilities.baibai,true);
    assert.equal(calls.length,0);
    const report=await exec('tt_memory',{},codex);
    assert.deepEqual(calls,[{before:3}]);
    assert.deepEqual([report.total,report.visible,report.summaries,report.chars,report.missing,report.activated],[3,2,1,4,1,1]);
    assert.doesNotMatch(JSON.stringify(report),/私人|fake/);
    returnedId='other';
    assert.equal((await exec('tt_memory',{},codex)).summaries,null);
    returnedId='fake';
    worldInfo.getLastActivation=async()=>{context.chatId='a';return null;};
    await assert.rejects(()=>exec('tt_memory',{},codex),/聊天已发生变化/);
    context.groupId='g';
    assert.equal((await exec('tt_memory',{},codex)).single,false);
    assert.equal(calls.length,3);
});

test('默认只读调试桥、无来源、工作台自身和系统扩展都不能触发写操作或确认框',async()=>{
    let approvals=0;
    const {exec,writes,extensions}=fixture({approve:()=>{approvals++;return true;}});
    for(const source of [codex,{}, {source:'agent',target:{kind:'chat'}}])
        await assert.rejects(()=>exec('tt_toggle_plugin',toggle,source));
    for(const name of [ID,'addon','third-party/unknown'])
        await assert.rejects(()=>exec('tt_toggle_plugin',{id:name,enabled:false},ui));
    extensions.extensionTypes[id]='system';
    await assert.rejects(()=>exec('tt_toggle_plugin',toggle,agent));
    assert.equal(approvals,0);
    assert.deepEqual(writes,[]);
});

test('同一套 Session 工具通过注册执行；每次操作单独确认、不自动刷新、写后复核',async()=>{
    const registrations=new Map(),prompts=[];
    const api={agent:{tools:{register:(definition,run)=>registrations.set(definition.name,run)}}};
    const {exec,writes}=fixture({approve:async prompt=>{prompts.push(prompt);return true;}});
    const tools=await registerTools(api,exec);
    assert.equal(tools.filter(t=>t.ok).length,20);
    const run=registrations.get('tt_toggle_plugin');
    const meta={...agent,signal:new AbortController().signal};
    const result=await run(toggle,meta);
    assert.deepEqual(result,{id,enabled:false,changed:true,reloadRequired:true});
    assert.equal(prompts[0].source,'agent');
    assert.equal(prompts[0].runId,'demo');
    assert.ok(prompts[0].detail.includes(id));
    assert.equal((await run(toggle,meta)).changed,false);
    assert.equal((await exec('tt_status',{},ui)).reloadRequired,true);
    await exec('tt_toggle_plugin',{id,enabled:true},ui);
    assert.equal(prompts.length,2);
    assert.deepEqual(writes,[{name:id,reload:false},{name:id,reload:false}]);
});

test('取消、拒绝、并发和确认期间目标变化不会写入；结束后锁释放',async()=>{
    let review=Promise.withResolvers(), busy=false;
    const {exec,writes,plugin}=fixture({approve:()=>review.promise,busy:()=>busy});
    const apply=()=>exec('tt_toggle_plugin',toggle,ui);
    const stop=new AbortController();
    const cancelled=exec('tt_toggle_plugin',toggle,{...agent,signal:stop.signal});
    await assert.rejects(apply,/正在确认/);
    stop.abort();
    await assert.rejects(cancelled,/取消/);
    review.resolve(true);
    review=Promise.withResolvers();
    const stale=apply();
    plugin.version='2';
    review.resolve(true);
    await assert.rejects(stale,/状态已变化/);
    review=Promise.withResolvers();
    const blocked=apply();
    busy=true;
    review.resolve(true);
    await assert.rejects(blocked,/状态已变化/);
    busy=false;
    review=Promise.withResolvers();
    review.resolve(false);
    await assert.rejects(apply,/取消/);
    assert.deepEqual(writes,[]);
});

test('审批超时或卸载工作台即拒绝，迟到确认无效',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    for(const end of ['timeout','dispose']) {
        const review=Promise.withResolvers();
        let signal;
        const {exec,writes,diagnostics}=fixture({approve:prompt=>{signal=prompt.signal;return review.promise;}});
        const pending=exec('tt_toggle_plugin',toggle,agent);
        if(end==='timeout') t.mock.timers.tick(45001);
        else diagnostics.dispose();
        assert.ok(signal.aborted);
        review.resolve(true);
        await assert.rejects(pending,/取消/);
        assert.deepEqual(writes,[]);
    }
});

test('宿主未真正改变开关或抛出异常时不声称成功，也不重试',async()=>{
    const {exec,extensions,context,off}=fixture({approve:()=>true});
    let attempts=0;
    extensions.disableExtension=()=>{attempts++;context.eventSource.emit('saved');};
    await assert.rejects(()=>exec('tt_toggle_plugin',toggle,ui),/无法确认/);
    extensions.disableExtension=()=>{attempts++;throw Error('private');};
    await assert.rejects(()=>exec('tt_toggle_plugin',toggle,agent),e=>/无法确认/.test(e.message) && !e.message.includes('private'));
    extensions.disableExtension=()=>{attempts++;off.add(id);};
    await assert.rejects(()=>exec('tt_toggle_plugin',toggle,ui),/无法确认/);
    assert.equal(attempts,3);
});

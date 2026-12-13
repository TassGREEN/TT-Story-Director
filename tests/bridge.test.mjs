import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { consume,createBridge } from '../bridge/client.js';
import { exchange } from '../bridge/transport.mjs';
import { temporaryExtension,simulatedRequest,selfTest } from '../bridge/self-test.mjs';
import { BRIDGE_TOOLS } from '../bridge/contract.js';
import { createDiagnostics } from '../diagnostics.js';
import { CATALOG, VERSION } from '../catalog.js';
import { connectionFixture } from './connection-fixture.mjs';

const fixture=t=>{
    const result=temporaryExtension();
    t.after(result.dispose);
    return result;
};
const waitFor=async predicate=>{
    const signal=AbortSignal.timeout(4000);
    for (;;) {
        const value=predicate();
        if(value) return value;
        await sleep(10,null,{signal});
    }
};
const getTicket=(f,previous)=>waitFor(()=>{
    const ticket=f.read();
    return ticket.key && ticket.key!==previous && ticket;
});
const options=execute=>({signal:AbortSignal.timeout(5000),request:simulatedRequest,execute});
const post=(ticket,path,body,origin='https://tauri.localhost')=>fetch('http://127.0.0.1:'+ticket.port+'/'+path,{
    method:'POST',headers:{origin},body:JSON.stringify(body),
});

test('isolated loopback self-test does not require a desktop profile',selfTest);

test('v2 loopback: catalog previews enforce full mode, denial returns no data and approval releases exactly one page',async t=>{
    const f=fixture(t),reviews=[];
    const ctx={characters:[{name:'Harbor',avatar:'a.png',description:'private'},{name:'Bay',avatar:'b.png'}]};
    let mode='debug',accept=false;
    const app=createDiagnostics({getMode:()=>mode,context:()=>ctx,busy:()=>false,
        approve:prompt=>{reviews.push(prompt);return accept;}});
    t.after(app.dispose);
    const receive=async()=>{
        const ticket=await getTicket(f);
        assert.equal(ticket.v,2);
        assert.doesNotMatch(JSON.stringify(ticket),/Harbor|private|query|limit|tt_characters/);
        return consume(ticket,{...options(app.execute),mode});
    };
    const list=()=>exchange(f.dir,'tt_characters',{query:'Harbor',limit:1},{timeoutMs:5000});
    const blocked=assert.rejects(list(),/完整控制/);
    assert.equal(await receive(),false);
    await blocked;
    assert.deepEqual(reviews,[]);
    mode='full';
    const denied=assert.rejects(list(),e=>/拒绝/.test(e.message) && !/Harbor|private/.test(e.message));
    assert.equal(await receive(),false);
    await denied;
    assert.equal(reviews[0].source,'codex');
    assert.equal(reviews[0].write,false);
    accept=true;
    const allowed=list();
    assert.equal(await receive(),true);
    const result=await allowed;
    assert.deepEqual(result,JSON.parse(reviews[1].preview));
    assert.equal(result.items[0].avatar,'a.png');
    assert.doesNotMatch(JSON.stringify(result),/Bay|private/);
    assert.deepEqual(f.read(),{});
});

const server=fileURLToPath(new URL('../bridge/server.mjs',import.meta.url));
const pageRequest=f=>(url,init)=>url.endsWith('runtime.link.json')?Response.json(f.read()):simulatedRequest(url,init);

test('无屏验收脚本只读：独立 MCP 进程遵守档位，不请求模型、不写配置、不输出名称',async t=>{
    const f=fixture(t),shared=connectionFixture(),calls=[];
    const access={storage:true,summaries:true,originals:true,automatic:true};
    const verify=fileURLToPath(new URL('./tt-live.mjs',import.meta.url));
    const app=createDiagnostics({...shared.options,getMode:()=>browser.mode,
        connections:{summary:async()=>({...await shared.connections.summary(),nativeSettingsAvailable:true})},
        sessionMemory:{capabilities:async()=>access},
        corrections:{access:async()=>({correctionAccess:true,inspectionAccess:true})},
        restartReady:async()=>false,loadWorld:async()=>null,loadPower:async()=>null,
        getTools:()=>CATALOG.map(()=>({ok:true})),approve:()=>assert.fail('unexpected review')});
    const browser=createBridge({request:pageRequest(f),execute:async(name,args,meta)=>{
        calls.push(name);
        if(name==='tt_inspect') return {version:VERSION,enabled:true,marker:true,entry:true,issues:[],name:'private'};
        return app.execute(name,args,meta);
    }});
    t.after(()=>{browser.stop();app.dispose();});
    browser.start();
    async function run(...args) {
        calls.length=0;
        const child=spawn(process.execPath,[verify,'--dir',f.dir,...args],{windowsHide:true});
        let out='',err='';
        child.stdout.on('data',chunk=>out+=chunk);
        child.stderr.on('data',chunk=>err+=chunk);
        const [code]=await once(child,'close');
        assert.equal(code,0,err);
        assert.doesNotMatch(out,/private|目标甲|reference-|model-A|fixture.invalid/);
        assert.deepEqual(f.read(),{});
        return JSON.parse(out);
    }
    assert.equal((await run()).mode,'read');
    assert.deepEqual(calls,['tt_status','tt_inspect']);
    browser.setMode('debug');
    const report=await run('--require-shared','--require-memory','--require-correction','--require-inspection','--require-format-plugins');
    assert.deepEqual(report.formatSources,{helper:true,template:true});
    assert.equal(report.inspectionAccess,true);
    assert.equal(report.correctionAccess,true);
    assert.deepEqual(report.assistantAccess,access);
    assert.deepEqual(calls,['tt_status','tt_inspect','tt_inspect','tt_inspect','tt_workspace','tt_events']);
    assert.equal(report.connection.directorReady,true);
    assert.equal(report.restartReady,false);
    assert.equal(report.registered,CATALOG.length);
    assert.equal(shared.calls.length+shared.saves.length,0);
    assert.equal(browser.mode,'debug');
});

test('real loopback: revoking permission invalidates an open dialog even after immediate regrant',async t=>{
    const f=fixture(t),entered=Promise.withResolvers(),review=Promise.withResolvers();
    let calls=0;
    const app=createDiagnostics({getMode:()=>browser.mode,context:()=>({
        generateRaw:async()=>{calls++;return 'private';},
    }),busy:()=>false,approve:item=>{entered.resolve(item);return review.promise;}});
    const browser=createBridge({request:pageRequest(f),execute:app.execute});
    t.after(()=>{browser.stop();app.dispose();});
    assert.throws(()=>browser.setMode('full'));
    browser.start();
    assert.equal(browser.mode,'read');
    assert.throws(()=>browser.setMode('all'));
    browser.setMode('debug');
    const call=assert.rejects(exchange(f.dir,'tt_test_generation',{prompt:'example private text'},
        {timeoutMs:6000}),/确认期间/);
    const item=await entered.promise;
    assert.equal(item.preview,'example private text');
    assert.equal(item.source,'codex');
    browser.setMode('read');
    browser.setMode('full');
    assert(item.signal.aborted);
    review.resolve(true);
    await call;
    assert.equal(calls,0);
    assert.deepEqual(f.read(),{});
    browser.stop();
    assert.equal(browser.mode,'off');
    browser.start();
    assert.equal(browser.mode,'full');
});

test('a cancelled bridge caller cannot commit during the heartbeat gap after approval',async t=>{
    const f=fixture(t),stop=new AbortController(),review=Promise.withResolvers(),entered=Promise.withResolvers();
    let calls=0;
    const app=createDiagnostics({getMode:()=>browser.mode,context:()=>({
        generateRaw:async()=>{calls++;return 'OK';},
    }),busy:()=>false,approve:()=>{entered.resolve();return review.promise;}});
    const browser=createBridge({request:pageRequest(f),execute:app.execute});
    t.after(()=>{browser.stop();app.dispose();});
    browser.start();
    browser.setMode('debug');
    const result=assert.rejects(exchange(f.dir,'tt_test_generation',{},{signal:stop.signal,timeoutMs:6000}),/已取消/);
    await entered.promise;
    stop.abort();
    await result;
    review.resolve(true);
    await waitFor(()=>f.read().key===undefined);
    await sleep(30);
    assert.equal(calls,0);
});

test('missing default APPDATA installation fails with explicit --dir guidance and no guessed profile',async t=>{
    const f=fixture(t);
    const child=spawn(process.execPath,[server,'--call','tt_status'],{
        env:{...process.env,APPDATA:f.dir},windowsHide:true,
    });
    let message='';
    child.stderr.on('data',chunk=>{message+=chunk;});
    const [code]=await once(child,'close');
    assert.equal(code,1);
    assert.match(message,/--dir/);
    assert.deepEqual(f.read(),{});
});

test('a new CLI process can take over immediately after the previous owner is forcibly terminated',async t=>{
    const f=fixture(t);
    const child=spawn(process.execPath,[server,'--dir',f.dir,'--call','tt_status'],{windowsHide:true});
    try {
        const abandoned=await getTicket(f);
        const closed=once(child,'close');
        child.kill('SIGKILL');
        await closed;
        const call=exchange(f.dir,'tt_events');
        const fresh=await getTicket(f,abandoned.key);
        assert.notEqual(fresh.proof,abandoned.proof);
        await consume(fresh,options(async name=>({name})));
        assert.deepEqual(await call,{name:'tt_events'});
        assert.deepEqual(f.read(),{});
    } finally {if(child.exitCode===null && child.signalCode===null) child.kill();}
});

test('only one window handles requests, then the standby takes over on release',async t=>{
    const f=fixture(t),states=[];
    let released;
    const locks={async request(name,settings,own){
        if (released && settings.ifAvailable) return own(null);
        if (released) await released.promise;
        const held=released=Promise.withResolvers();
        try {return await own({name});}
        finally {released=null;held.resolve();}
    }};
    const windowFor=label=>createBridge({
        locks,request:pageRequest(f),onState:state=>states.push([label,state.status]),
        execute:async()=>({window:label}),
    });
    const a=windowFor('a'),b=windowFor('b');
    t.after(()=>{a.stop();b.stop();});
    const first=exchange(f.dir,'tt_status');
    await getTicket(f);
    a.start();b.start();
    assert.deepEqual(await first,{window:'a'});
    assert(!states.some(([w,s])=>w==='b' && s==='working'));
    const second=exchange(f.dir,'tt_status');
    await getTicket(f);
    a.stop();
    assert.deepEqual(await second,{window:'b'});
});

test('an MCP cancellation after pickup aborts a stalled page-side operation and suppresses the late POST',async t=>{
    const f=fixture(t),cancel=new AbortController(),entered=Promise.withResolvers();
    let replies=0;
    const browser=createBridge({
        request:(url,init)=>{
            if (url.endsWith('/done'))replies++;
            return pageRequest(f)(url,init);
        },
        async execute(name,args,{signal}){
            entered.resolve(signal);
            await once(signal,'abort');
            return {late:true};
        },
    });
    t.after(()=>browser.stop());
    const call=assert.rejects(exchange(f.dir,'tt_logs',{},{signal:cancel.signal}),/已取消/);
    await getTicket(f);
    browser.start();
    const active=await entered.promise;
    cancel.abort();
    await call;
    await waitFor(()=>active.aborted);
    assert.equal(replies,0);
});

test('only the exact TT origin and a fresh, confirmed single-use ticket can return diagnostics',async t=>{
    const f=fixture(t);
    const call=exchange(f.dir,'tt_status');
    const ticket=await getTicket(f);
    assert.equal(ticket.name,undefined);
    assert.equal(ticket.args,undefined);
    assert.equal((await post(ticket,'take',{key:ticket.key},'http://tauri.localhost.invalid')).status,403);
    assert.equal((await post(ticket,'take',{key:'wrong'})).status,403);
    assert.equal((await post(ticket,'done',{key:ticket.key,proof:ticket.proof,payload:{ok:true}})).status,403);
    const {name,proof}=await (await post(ticket,'take',{key:ticket.key})).json();
    assert.equal(name,'tt_status');
    assert.equal(proof,ticket.proof);
    assert.equal((await post(ticket,'take',{key:ticket.key})).status,409);
    assert.equal((await post(ticket,'done',{key:ticket.key,proof:'wrong',payload:{ok:true}})).status,403);
    await post(ticket,'done',{key:ticket.key,proof,payload:{ok:true,data:{ready:true}}});
    assert.deepEqual(await call,{ready:true});
    assert.deepEqual(f.read(),{});
    await assert.rejects(post(ticket,'take',{}));
});

test('the browser does not invoke arbitrary tools, writes, stale tickets or invalid arguments',async()=>{
    const mock={v:1,key:'a'.repeat(48),proof:'b'.repeat(48),port:5000,until:Date.now()+5000};
    let executions=0,requests=0;
    const request=async()=>{requests++;return Response.json({proof:mock.proof,name:'tt_toggle_plugin',args:{enabled:false,id:'third-party/demo'}});};
    const opts={...options(()=>executions++),request};
    for(const ticket of [{...mock,until:Date.now()-1},{...mock,port:'5000'},{...mock,key:mock.proof}]) {
        assert.equal(await consume(ticket,opts),false);
    }
    assert.equal(requests,0);
    await assert.rejects(consume(mock,opts),/不支持/);
    for(const job of [{name:'tt_status',proof:'wrong'},{name:'tt_status',args:{code:'not allowed'},proof:mock.proof},
        {name:'tt_workspace',args:{},proof:mock.proof},{name:'tt_characters',args:{},proof:mock.proof},
        {name:'app.evaluate',proof:mock.proof}]) {
        await assert.rejects(consume(mock,{...opts,request:async()=>Response.json(job)}));
    }
    assert.equal(executions,0);
});

test('independent checks serialize and a stale process lock is recovered without overwriting the live request',async t=>{
    const f=fixture(t);
    mkdirSync(f.link+'.lock');
    writeFileSync(join(f.link+'.lock','2147483646-'+'a'.repeat(48)),'');
    const first=exchange(f.dir,'tt_status');
    const ticket=await getTicket(f);
    const second=exchange(f.dir,'tt_memory');
    const opts=options(async name=>({name}));
    assert.equal(f.read().key,ticket.key);
    assert.equal(await consume(ticket,opts),true);
    assert.deepEqual(await first,{name:'tt_status'});
    const next=await getTicket(f,ticket.key);
    assert.equal(await consume(next,opts),true);
    assert.deepEqual(await second,{name:'tt_memory'});
    assert.deepEqual(f.read(),{});
    assert.deepEqual(readdirSync(f.dir).sort(),['bridge','runtime.link.json']);
});

test('timeout, tool failure, and user disconnect leave no pending work or error text in the ticket',async t=>{
    const f=fixture(t);
    await assert.rejects(exchange(f.dir,'tt_status',{},{timeoutMs:50}),/未收到/);
    assert.deepEqual(f.read(),{});
    const call=assert.rejects(exchange(f.dir,'tt_inspect',{id:'third-party/fixture'}),e=>!e.message.includes('private')&&/未能完成/.test(e.message));
    const ticket=await getTicket(f);
    assert.equal(await consume(ticket,options(()=>{throw Error('private');})),false);
    await call;
    const states=[];
    const controller=new AbortController();
    const entered=Promise.withResolvers();
    const browser=createBridge({
        request:pageRequest(f),
        async execute(name,args,{signal}) {entered.resolve(signal);await once(signal,'abort');return {ready:false};},
        onState:state=>states.push(state.status),
    });
    const check=assert.rejects(exchange(f.dir,'tt_status',{},{signal:controller.signal}),/已取消/);
    await getTicket(f);
    browser.start();
    browser.start();
    const active=await entered.promise;
    browser.stop();
    assert.equal(active.aborted,true);
    controller.abort();
    await check;
    assert.deepEqual(states,['waiting','working','off']);
    assert.deepEqual(f.read(),{});
});

test('stdio MCP negotiates both lifecycles, validates inputs, supports a round trip, and consumes cancellation',async t=>{
    const f=fixture(t);
    const child=spawn(process.execPath,[server,'--dir',f.dir],{
        stdio:['pipe','pipe','pipe'],windowsHide:true,
    });
    t.after(()=>{if(child.exitCode===null) child.kill();});
    const messages=[];
    createInterface({input:child.stdout}).on('line',line=>messages.push(JSON.parse(line)));
    const send=(id,method,params={})=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    const read=id=>waitFor(()=>messages.find(m=>m.id===id));
    send(0,'initialize',{protocolVersion:'2025-11-25',capabilities:{}});
    assert.equal((await read(0)).result.protocolVersion,'2025-11-25');
    send(undefined,'notifications/initialized');
    send(1,'server/discover');
    assert.ok((await read(1)).result.supportedVersions.includes('2026-07-28'));
    send(2,'tools/list');
    const {tools}=(await read(2)).result;
    assert.deepEqual(tools.map(t=>t.name),BRIDGE_TOOLS.map(t=>t.name));
    assert.ok(tools.find(t=>t.name==='tt_status').annotations.readOnlyHint);
    for(const name of ['tt_toggle_plugin','tt_set_plugin_setting','tt_chat_send','tt_test_generation','tt_native',
        'tt_open_character','tt_select_preset','tt_set_worldbook','tt_set_display']) {
        const hints=tools.find(t=>t.name===name).annotations;
        assert.equal(hints.readOnlyHint,false);
        assert.equal(hints.idempotentHint,false);
    }
    send(3,'tools/call',{name:'tt_toggle_plugin',arguments:{id:'third-party/fixture',enabled:false}});
    send(4,'tools/call',{name:'tt_status',arguments:{url:'not permitted'}});
    const denied=await getTicket(f);
    assert.equal(denied.v,2);
    assert.equal(await consume(denied,options(()=>assert.fail('must not invoke'))),false);
    const refusal=(await read(3)).result;
    assert.equal(refusal.isError,true);
    assert.match(refusal.content[0].text,/调试或完整控制/);
    assert.equal((await read(4)).error.code,-32602);
    assert.deepEqual(f.read(),{});
    send('inspect','tools/call',{name:'tt_inspect',arguments:{id:'third-party/fixture'}});
    const ticket=await getTicket(f);
    await consume(ticket,options((name,args,meta)=>({name,id:args.id,source:meta.source})));
    const result=(await read('inspect')).result;
    assert.deepEqual(result.structuredContent,{name:'tt_inspect',id:'third-party/fixture',source:'codex'});
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    send(6,'tools/call',{name:'tt_events'});
    await getTicket(f);
    send(undefined,'notifications/cancelled',{requestId:6});
    await waitFor(()=>!f.read().key);
    send(7,'ping');
    assert.deepEqual((await read(7)).result,{});
    assert(!messages.some(m=>m.id===6));
    // Same MCP process and catalog; a real page-side approval is required.
    const name='tt_chat_send',args={text:'test message'};
    send(8,'tools/call',{name,arguments:{...args,mode:'full'}});
    assert.equal((await read(8)).error.code,-32602);
    send(9,'tools/call',{name,arguments:args});
    const elevated=await getTicket(f);
    assert(!JSON.stringify(elevated).includes('test message'));
    const chat=[],reviews=[];
    const app=createDiagnostics({getMode:()=>'full',context:()=>({chat,chatId:'demo',characterId:1}),busy:()=>false,
        host:{sendMessageAsUser:async mes=>chat.push({is_user:true,mes})},
        approve:item=>{reviews.push(item.preview);return true;}});
    const doc=globalThis.document,input={value:''};
    globalThis.document={getElementById:key=>key==='send_textarea'?input:{files:[]},querySelector:()=>null};
    try {
        assert.equal(await consume(elevated,{...options(app.execute),mode:'full'}),true);
        assert.equal((await read(9)).result.structuredContent.accepted,true);
        assert.deepEqual(chat,[{is_user:true,mes:args.text}]);
        assert.deepEqual(reviews,[args.text]);
    } finally {globalThis.document=doc;app.dispose();}
    child.stdin.end();
    const [code]=await once(child,'exit');
    assert.equal(code,0);
});

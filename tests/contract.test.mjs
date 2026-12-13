import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECK_TOOL, FIX_TOOL, checkedTool, registerTools, toolId } from '../catalog.js';
import { allowed, saveTools, updateProfile } from '../profile.js';

const status='extension/third-party/TT-Workbench:tt_status';
const events='extension/third-party/TT-Workbench:tt_events';
const toggle='extension/third-party/TT-Workbench:tt_toggle_plugin';
const other='extension/third-party/another:tt_status';

function nativeProfile() {
    return {
        id:'in-app-assistant',schemaVersion:5,
        model:{mode:'connectionRef',connectionRef:'test',modelId:'first'},
        preset:{mode:'ref',ref:{apiId:'openai',name:'Agent'}},
        instructions:{agentSystemPrompt:'原有指令'},
        skills:{visible:['*'],deny:['example']},
        tools:{
            allow:['builtin:workspace.read_file',status,other,'mcp/example:list',toggle],
            deny:['extension/in-app-agent:app.evaluate',toggle],
            toolDescriptions:{[other]:'原有工具说明'},externalResultInlineCharLimit:24000,
        },
    };
}
async function registrations(execute=()=>{},failName) {
    const callbacks=new Map();
    const tools={async register(definition,callback) {
        if (definition.name===failName) throw Error('unavailable');
        const id='extension/'+definition.extensionId+':'+definition.name;
        callbacks.set(id,{definition,callback});
    }};
    return {callbacks,registered:await registerTools({agent:{tools}},execute)};
}

test('原生工具仅注册给 Session；拒绝聊天和已取消调用，传递运行身份及异步回执',async()=>{
    const calls=[];
    const {registered,callbacks}=await registrations(async(name,args,meta)=>{
        calls.push({name,args,meta});
        return {done:true};
    });
    assert(registered.some(r=>r.id===status && r.ok && !r.write));
    assert(registered.some(r=>r.id===toggle && r.ok && r.write));
    for (const {id} of registered) assert.deepEqual(callbacks.get(id).definition.contexts,['session']);
    const {callback}=callbacks.get(status);
    const signal=new AbortController().signal;
    const target={kind:'session',sessionId:'s1'};
    const context={signal,target,runId:'r1'};
    await assert.rejects(callback({},{...context,target:{kind:'chat',stableChatId:'chat'}}));
    await assert.rejects(callback({},{...context,signal:AbortSignal.abort()}));
    assert.equal(calls.length,0);
    assert.deepEqual(await callback({},context),{done:true});
    assert.deepEqual(calls,[{name:'tt_status',args:{},meta:{signal,target,runId:'r1',source:'agent'}}]);
});

test('Session 工具参数都声明单一类型；按楼工具用字符串，避免兼容网关在对话开始前拒收整组工具',async()=>{
    const {callbacks}=await registrations();
    for(const {definition} of callbacks.values()) {
        for(const [field,schema] of Object.entries(definition.inputSchema.properties)) {
            const where=definition.name+'.'+field;
            assert.equal(typeof schema.type,'string',where);
            for(const keyword of ['anyOf','oneOf','allOf']) assert(!Object.hasOwn(schema,keyword),where);
        }
    }
    for(const name of [CHECK_TOOL,FIX_TOOL]) {
        const {inputSchema}=callbacks.get(toolId(name)).definition;
        assert.equal(inputSchema.properties.floors.type,'string');
        assert.equal(inputSchema.required.includes('floors'),name===CHECK_TOOL);
    }
});

test('两种按楼工具保留旧整数楼号边界，不强制转换其他参数或放宽校正操作',()=>{
    for(const name of [CHECK_TOOL,FIX_TOOL]) {
        const check=args=>checkedTool(name,args,true,true);
        for(const floors of [0,37,99999999,'0','37','37,39','37-43','latest','last:3']) {
            const args=Object.freeze({floors});
            assert.equal(check(args).name,name);
        }
        for(const floors of [-1,100000000,3.5,NaN,Infinity,null,[],[37],true,'',' '.repeat(4),'2'.repeat(101)])
            assert.throws(()=>check({floors}));
    }
    assert.throws(()=>checkedTool(FIX_TOOL,{floors:'2',reference:'1'},true,true));
    assert.throws(()=>checkedTool(FIX_TOOL,{action:'undo',floors:0},true,true));
    assert.throws(()=>checkedTool('tt_inspect',{id:37},true,true));
});

test('个别工具注册失败仍可保存可用项目；拒绝越权追加其他 ID 或未注册工具',async()=>{
    const {registered}=await registrations(undefined,'tt_events');
    const profile=nativeProfile();
    assert(registered.find(t=>t.id===events && !t.ok));
    assert.deepEqual(allowed(profile),[status]);
    assert.throws(()=>updateProfile(profile,[events],registered),/未注册/);
    assert.throws(()=>updateProfile(profile,[other],registered),/未注册/);
    assert.throws(()=>updateProfile(null,[],registered),/模型/);
    assert.deepEqual(allowed(updateProfile(profile,[status,status],registered)),[status]);
});

test('保存只合并工作台选择，保留新近修改的模型、指令、内置工具、其他扩展和 MCP',async()=>{
    const {registered}=await registrations();
    const before=nativeProfile();
    const baseline=allowed(before);
    // The native drawer changed unrelated settings while the checklist was open.
    before.model.modelId='new-model';
    before.instructions.agentSystemPrompt='更新的指令';
    before.tools.allow.push('builtin:workspace.search_files');
    const snapshot=structuredClone(before);
    let active=before;
    const saves=[];
    const profile={load:async()=>({profile:active}),save:async value=>{
        saves.push(value);
        active=structuredClone(value);
    }};
    const saved=await saveTools({agent:{sessions:{profile}}},baseline,[events,toggle],registered);
    const expected=structuredClone(snapshot);
    expected.tools.allow=['builtin:workspace.read_file',other,'mcp/example:list','builtin:workspace.search_files',events,toggle];
    expected.tools.deny=['extension/in-app-agent:app.evaluate'];
    assert.deepEqual(saves,[expected]);
    assert.deepEqual(saved,expected);
    assert.deepEqual(before,snapshot);
});

test('共享工具清单被别人改动时拒绝覆盖，回读未生效时不重复提交',async()=>{
    const {registered}=await registrations();
    const value=nativeProfile();
    let writes=0;
    const profile={load:async()=>({profile:value}),save:async()=>{writes++;}};
    const api={agent:{sessions:{profile}}};
    await assert.rejects(saveTools(api,[events],[],registered),/发生变化/);
    assert.equal(writes,0);
    await assert.rejects(saveTools(api,[status],[events],registered),/确认/);
    assert.equal(writes,1);
});

test('全部取消授权后若宿主回读空配置，仍不能宣称已保存',async()=>{
    const {registered}=await registrations();
    let active=nativeProfile();
    const profile={load:async()=>({profile:active}),save:async()=>{active=null;}};
    await assert.rejects(saveTools({agent:{sessions:{profile}}},[status],[],registered),/确认/);
});

test('即使工作台选择一致，回读丢失其他权限、指令或模型绑定时也不能显示成功',async()=>{
    const {registered}=await registrations();
    const changed=[
        p=>{p.tools.allow=p.tools.allow.filter(t=>t!==other);},
        p=>{p.tools.deny=[];},
        p=>{p.instructions.agentSystemPrompt='意外覆盖';},
        p=>{p.model.modelId='changed';},
        p=>{p.model.connectionRef='another-provider';},
    ];
    for(const change of changed) {
        let active=nativeProfile();
        const profile={load:async()=>({profile:active}),save:async value=>{
            active=structuredClone(value);
            change(active);
        }};
        await assert.rejects(saveTools({agent:{sessions:{profile}}},[status],[events],registered),/确认/);
    }
});

test('只读入口不接受写工具；未声明字段和伪布尔值在执行前被拒绝',()=>{
    const id='third-party/example';
    assert.throws(()=>checkedTool('tt_toggle_plugin',{id,enabled:false}),/不支持/);
    assert.throws(()=>checkedTool('tt_toggle_plugin',{id,enabled:'false'},true),/布尔/);
    assert.throws(()=>checkedTool('tt_status',{code:'not allowed'}),/参数/);
    assert.throws(()=>checkedTool('tt_inspect',Object.create({id})),/参数/);
    assert.equal(checkedTool('tt_inspect',{id}).name,'tt_inspect');
});

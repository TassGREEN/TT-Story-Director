import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerTools, checkedTool } from '../catalog.js';
import { createDiagnostics } from '../diagnostics.js';
import { BRIDGE_TOOLS, checkBridgeTool, parseScript } from '../bridge/contract.js';

const fail=code=>error=>error.code===code;
const session={target:{kind:'session',sessionId:'fixture'},runId:'demo',signal:new AbortController().signal};

function setup(t) {
    const seen=[],actions=[];
    const state={mode:'full',busy:false,approve:()=>true,saved:true,prior:'1'};
    const names=['次日','夜航','夜航 · 近景'];
    const manager={
        getAllPresets:()=>[...names],getSelectedPresetName:()=>names[Number(state.prior)],
        getSelectedPreset:()=>state.prior,findPreset:n=>names.includes(n)?String(names.indexOf(n)):undefined,
        selectPreset:async value=>{actions.push(['preset',value]);state.prior=value;},
        getPresetList(){assert.fail('must not inspect preset contents');},
    };
    const ctx={
        characters:[
            {avatar:'same.png',name:'同名',fav:'false',chat:'private-history',data:{extensions:{world:'主书'}}},
            {avatar:'other.png',name:'同名',fav:'true'},
            {avatar:'road.png',name:'旅人',fav:true},
        ],characterId:0,groupId:null,chatId:'private-history',chat:[{mes:'private-text'}],
        tags:[{id:'2',name:'栖霞馆'}],tagMap:{'other.png':[2]},
        mainApi:'openai',getPresetManager:()=>manager,chatCompletionSettings:{bind_preset_to_connection:false},
        powerUserSettings:{font_scale:1.12,chat_width:60,chat_display:1,reduced_motion:true,noShadows:false,
            fast_ui_mode:true,persona_description_lorebook:'人设书',custom_css:'private-css'},
        chatMetadata:{world_info:'对话书'},
        eventSource:new EventEmitter(),
        eventTypes:{CHAT_CHANGED:'chat',PRESET_CHANGED:'preset',MESSAGE_EDITED:'edit'},
        selectCharacterById:async (index,opts)=>{
            actions.push(['character',index,opts]);ctx.characterId=index;ctx.chatId='next';ctx.eventSource.emit('chat');
        },
    };
    Object.defineProperty(ctx.characters[0],'description',{get:()=>assert.fail('no full cards')});
    const world={
        world_names:['主书','共用','附书','对话书','人设书','未挂载'],
        selected_world_info:['主书','共用'],
        world_info:{charLore:[{name:'same',extraBooks:['附书','共用']}]},
        loadWorldInfo:()=>assert.fail('no book text'),
    };
    const host={saveSettings:async()=>{actions.push('save');return state.saved;}};
    const registrations=new Map();
    const api={agent:{tools:{register:(d,run)=>registrations.set(d.name,run)}}};
    const app=createDiagnostics({
        api,context:()=>ctx,host,busy:()=>state.busy,getMode:()=>state.mode,
        loadWorld:async()=>world,loadPower:async()=>({}),getTools:()=>registered,
        approve:prompt=>{seen.push(prompt);return state.approve(prompt);},
    });
    const registered=registerTools(api,app.execute);
    const agent=(name,args={})=>registrations.get(name)(args,session);
    const run=(name,args={},extra={})=>app.execute(name,args,{source:'codex',beforeCommit:async()=>{},...extra});
    t.after(app.dispose);
    return {seen,actions,state,manager,names,ctx,world,host,app,agent,run,registrations};
}

function composer(t) {
    const old=globalThis.document;
    const fields={send_textarea:{value:''},file_form_input:{files:[]}};
    const doc=globalThis.document={getElementById:key=>fields[key],querySelector:()=>null};
    t.after(()=>{if(old===undefined) delete globalThis.document; else globalThis.document=old;});
    return {...fields,doc};
}

test('酒馆概览仅给数量、原生标量和能力；与目录、详情分权，宿主部分不可用时不伪造空目录',async t=>{
    const {run,agent,state,seen,ctx,world}=setup(t);
    state.mode='debug';
    Object.defineProperty(ctx,'tags',{get:()=>assert.fail('summary does not construct a tag directory')});
    Object.defineProperty(world,'world_info',{get:()=>assert.fail('summary does not build binding lists')});
    const report=await run('tt_workspace');
    assert.deepEqual(report.counts,{characters:3,favorites:2,presets:3,worldbooks:6,globalWorldbooks:2,themes:null});
    assert.deepEqual(report.display,{fontPercent:112,widthPercent:60,layout:'bubbles',noBlur:true,noShadows:false,reducedMotion:true});
    assert.deepEqual(report.session,{registered:21,failed:[]});
    assert.doesNotMatch(JSON.stringify(report),/same|other|private|同名|旅人|夜航|主书|附书|栖霞馆/);
    assert.equal(seen.length,0);
    await assert.rejects(run('tt_characters'),fail('full'));
    state.mode='read';
    await assert.rejects(run('tt_workspace'),fail('debug'));
    ctx.getPresetManager=()=>null;
    world.selected_world_info=undefined;
    const partial=await agent('tt_workspace');
    assert.equal(partial.counts.characters,3);
    assert.equal(partial.counts.presets,null);
    assert.equal(partial.counts.worldbooks,null);
    assert.equal(partial.capabilities.selectPreset,false);
    assert.equal(seen.length,0);
});

test('权限、旧版桥和脚本隔离；Session 拒绝聊天身份与任意参数，MCP 拒绝相同的越界输入',async t=>{
    const {registrations,run,agent,app,actions,seen}=setup(t);
    for(const tool of BRIDGE_TOOLS.filter(t=>t.workspace)) {
        assert.throws(()=>checkedTool(tool.name,{}));
        assert.throws(()=>parseScript(tool.name));
        await assert.rejects(registrations.get(tool.name)({},{...session,target:{kind:'chat'}}));
        await assert.rejects(app.execute(tool.name,{},{source:'agent',target:{kind:'chat'}}));
        assert.equal(tool.confirm,tool.name!=='tt_workspace');
        assert.equal(tool.mode,tool.name==='tt_workspace'?'debug':'full');
    }
    for(const [name,args] of [
        ['tt_workspace',{mode:'full'}],['tt_presets',{limit:21}],['tt_characters',{offset:-1}],
        ['tt_characters',{query:'\u202eoops'}],['tt_characters',{filter:'linked'}],
        ['tt_worldbooks',{includeContent:true}],['tt_themes',{limit:2.5}],['tt_presets',Object.create({query:'x'})],
        ['tt_open_character',{avatar:'../same.png'}],['tt_open_character',{avatar:'a\\b.png'}],
        ['tt_open_character',{avatar:1}],['tt_select_preset',{name:'\t'}],
        ['tt_set_worldbook',{name:'主书',enabled:'false'}],['tt_set_display',{}],
        ['tt_set_display',{theme:'夜',layout:'document'}],['tt_set_display',{fontPercent:100.1}],
        ['tt_set_display',{widthPercent:24}],['tt_set_display',{widthPercent:101}],['tt_set_display',{fontPercent:151}],
        ['tt_set_display',{noShadows:1}],['tt_set_display',{layout:2}],['tt_set_display',{css:'body{}'}],
        ['tt_set_display',JSON.parse('{"__proto__":{"x":1}}')],['tt_set_display',{constructor:'test'}],
    ]) {
        assert.throws(()=>checkBridgeTool(name,args,'full'),fail('invalid'));
        await assert.rejects(run(name,args));
        await assert.rejects(agent(name,args));
    }
    assert.deepEqual(actions,[]);
    assert.deepEqual(seen,[]);
});

test('书架按本地标签、收藏与同名卡筛选；准确预览分页结果，禁带卡片和存档正文',async t=>{
    const {run,agent,seen,ctx}=setup(t);
    const page=await agent('tt_characters',{query:'同名',limit:1});
    assert.equal(page.total,2);
    assert.equal(page.nextOffset,1);
    assert.deepEqual(page.items[0],{avatar:'same.png',current:true,favorite:false,name:'同名',tags:[],moreTags:0});
    assert.deepEqual(page,JSON.parse(seen.at(-1).preview));
    assert.equal(seen.at(-1).source,'agent');
    assert.equal(seen.at(-1).write,false);
    const next=await run('tt_characters',{query:'同名',limit:1,offset:page.nextOffset});
    assert.equal(next.nextOffset,null);
    assert.equal(next.items[0].avatar,'other.png');
    assert.deepEqual(next.items,(await run('tt_characters',{filter:'favorites',query:'栖霞'})).items);
    assert.equal((await run('tt_characters',{query:'ROAD'})).items[0].favorite,true);
    ctx.groupId='g';
    assert.equal((await run('tt_characters',{filter:'current'})).total,0);
    assert.doesNotMatch(JSON.stringify(seen),/private-/);
    assert.doesNotMatch(JSON.stringify(await run('tt_events')),/same|other|private|旅人|栖霞|同名/);
});

test('多标签书架搜索涵盖第九个及以后的标签，预览和结果仍限制八个；翻页越界不返回其他卡',async t=>{
    const {ctx,seen,agent}=setup(t);
    ctx.tags=Array.from({length:11},(_,id)=>({id,name:'标签-'+id}));
    ctx.tagMap['other.png']=ctx.tags.map(t=>t.id);
    const page=await agent('tt_characters',{query:'标签-10'});
    assert.equal(page.total,1);
    assert.equal(page.items[0].moreTags,3);
    assert.equal(page.items[0].tags.length,8);
    assert(page.items[0].tags.includes('标签-10'));
    assert.deepEqual(page,JSON.parse(seen.at(-1).preview));
    assert.deepEqual(await agent('tt_characters',{query:'标签-10',offset:1}),
        {items:[],offset:1,total:1,nextOffset:null});
});

test('预设和世界书只投影目录；区分多来源、额外角色书及未挂载书，不把挂载当激活',async t=>{
    const {run,agent,seen}=setup(t);
    const active=await run('tt_presets',{filter:'current'});
    assert.deepEqual(active.items,[{name:'夜航',current:true}]);
    assert.equal((await agent('tt_presets',{query:'夜航'})).total,2);
    const rows=await agent('tt_worldbooks',{filter:'linked'});
    assert.equal(rows.total,5);
    assert.deepEqual(rows.items.map(b=>b.sources),[['global','character'],['global','auxiliary'],['auxiliary'],['chat'],['persona']]);
    assert.deepEqual(rows,JSON.parse(seen.at(-1).preview));
    assert.equal((await run('tt_worldbooks',{filter:'global'})).total,2);
    assert.equal((await run('tt_worldbooks',{query:'未挂载'})).items[0].global,false);
});

test('拒绝、确认期间目录变化、切聊天或权限收回均不泄露页面；空结果也经过预览',async t=>{
    const {run,ctx,names,seen,state}=setup(t);
    state.approve=()=>false;
    await assert.rejects(run('tt_presets',{query:'不存在'}),fail('denied'));
    assert.deepEqual(JSON.parse(seen.at(-1).preview).items,[]);
    state.approve=()=>{names[1]='变了';return true;};
    await assert.rejects(run('tt_presets'),fail('stale'));
    state.approve=()=>{ctx.chatId='elsewhere';return true;};
    await assert.rejects(run('tt_worldbooks'),fail('stale'));
    state.approve=()=>{state.mode='read';return true;};
    await assert.rejects(run('tt_characters'),fail('full'));
    assert.equal((await run('tt_status')).bridgeBusy,false);
});

test('打开角色按完整头像文件匹配，切换前等候待保存编辑，复核当前角色；相同目标不重开',async t=>{
    composer(t);
    const {agent,run,host,actions,ctx}=setup(t);
    const args={avatar:'other.png'};
    host.flushDebouncedChatSave=async()=>actions.push('flush');
    assert.deepEqual(await agent('tt_open_character',args),{...args,opened:true,changed:true});
    assert.deepEqual(actions,['flush',['character',1,{switchMenu:false}]]);
    assert.equal((await run('tt_open_character',args)).changed,false);
    assert.equal(actions.length,2);
    ctx.characters.push({...ctx.characters[1]});
    await assert.rejects(run('tt_open_character',args),fail('target'));
    await assert.rejects(run('tt_open_character',{avatar:'同名'}),fail('target'));
});

test('切卡在草稿、附件、编辑、忙碌、保存中和确认后有新输入时均停止，不误开同名卡',async t=>{
    const {send_textarea:input,file_form_input:file,doc}=composer(t);
    const {run,host,state,actions,ctx}=setup(t);
    const open=()=>run('tt_open_character',{avatar:'other.png'});
    input.value='正在写';await assert.rejects(open(),fail('draft'));assert.equal(input.value,'正在写');input.value='';
    file.files=[{}];await assert.rejects(open(),fail('draft'));file.files=[];
    doc.querySelector=()=>({});await assert.rejects(open(),fail('draft'));doc.querySelector=()=>null;
    host.isChatSaving=true;await assert.rejects(open(),fail('busy'));host.isChatSaving=false;
    state.busy=true;await assert.rejects(open(),fail('busy'));state.busy=false;
    host.flushDebouncedChatSave=()=>actions.push('unexpected-flush');
    state.approve=()=>{input.value='临时输入';return true;};
    await assert.rejects(open(),fail('draft'));input.value='';
    state.approve=()=>{ctx.characters.reverse();return true;};
    await assert.rejects(open(),fail('stale'));
    state.approve=()=>true;
    host.flushDebouncedChatSave=async()=>{ctx.eventSource.emit('edit');};
    await assert.rejects(open(),fail('stale'));
    assert.deepEqual(actions,[]);
});

test('切卡等待保存期间撤销、出现草稿或主聊天 Agent 接管时，不提交切换',async t=>{
    const {send_textarea:input}=composer(t);
    const {run,host,state,actions}=setup(t);
    const open=()=>run('tt_open_character',{avatar:'other.png'});
    host.flushDebouncedChatSave=async()=>{state.mode='debug';};
    await assert.rejects(open(),fail('full'));
    state.mode='full';
    host.flushDebouncedChatSave=async()=>{input.value='新输入';};
    await assert.rejects(open(),fail('draft'));
    input.value='';
    host.canSubmitAgentGuidance=()=>true;
    await assert.rejects(open(),fail('busy'));
    assert.deepEqual(actions,[]);
});

test('主聊天预设用宿主选项值而非名称或序号；等待宿主应用；无变化不重复保存',async t=>{
    const {agent,run,actions,state,manager,seen}=setup(t);
    const args={name:'次日'};
    manager.selectPreset=async value=>{await Promise.resolve();state.prior=value;actions.push(value);};
    assert.deepEqual(await run('tt_select_preset',args),{name:'次日',changed:true});
    assert.equal(seen[0].write,true);
    assert.match(seen[0].detail,/夜航.*次日/);
    assert.equal((await agent('tt_select_preset',args)).changed,false);
    assert.deepEqual(actions,['0','save']);
});

test('预设控件禁用、目标值重复时不触发切换；宿主下拉框切换而设置未更新时不报告成功',async t=>{
    const {run,ctx,manager,actions}=setup(t);
    const apply=()=>run('tt_select_preset',{name:'次日'});
    const option={text:'次日',value:'0',disabled:false};
    const picker={disabled:true,options:[option]};
    manager.select=[picker];
    assert.equal((await run('tt_workspace')).capabilities.selectPreset,false);
    await assert.rejects(apply(),fail('locked'));
    picker.disabled=false;
    picker.options.push({...option,text:'其他'});
    await assert.rejects(apply(),fail('locked'));
    assert.deepEqual(actions,[]);
    picker.options.pop();
    ctx.chatCompletionSettings.preset_settings_openai='夜航';
    await assert.rejects(apply(),fail('unknown'));
    assert.deepEqual(actions,[['preset','0']]);
});

test('预设同名歧义、改绑、改选和连接变化均拒绝；宿主未应用或保存失败仅报告不确定，不重试',async t=>{
    const {run,state,ctx,manager,names,actions}=setup(t);
    const apply=()=>run('tt_select_preset',{name:'次日'});
    names.push('次日');await assert.rejects(apply(),fail('target'));names.pop();
    state.approve=()=>{ctx.chatCompletionSettings.bind_preset_to_connection=true;return true;};
    await assert.rejects(apply(),fail('stale'));
    state.approve=()=>{state.prior='2';return true;};
    await assert.rejects(apply(),fail('stale'));
    state.approve=()=>{ctx.mainApi='another';return true;};
    await assert.rejects(apply(),fail('stale'));
    assert.deepEqual(actions,[]);
    state.approve=()=>true;
    manager.selectPreset=async()=>actions.push('ignored');
    await assert.rejects(apply(),fail('unknown'));
    manager.selectPreset=async value=>{state.prior=value;actions.push(value);};
    state.saved=false;
    await assert.rejects(apply(),fail('unknown'));
    assert.deepEqual(actions,['ignored','0','save']);
});

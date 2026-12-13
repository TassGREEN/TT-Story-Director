import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHistorySettings, readBaiBai, historySummary } from '../director/baibai.js';
import { makeMessages } from '../director/prompt.js';
import { createController } from '../director/controller.js';

const on={enabled:true};
const ctx={getCurrentChatId:()=>'A',name2:'旅人',characterId:0,characters:[{avatar:'fixture.png'}],chat:[
    {mes:'旧楼',is_system:true}, {mes:'旧楼二',is_system:true},
    {mes:'问路',is_user:true}, {mes:'系统通知',is_system:true}, {mes:'向北走。'},
]};
const rows=[{floor:2,role:'user',text:'问路'},{floor:4,role:'assistant',text:'向北走。'}];
const chat={id:'A',characterName:'旅人',length:5,groupId:null};
const history={apiVersion:1,chat,before:2,coverage:{complete:true,missingAiFloors:[]},
    text:'出发前约在桥边会合。',relativeText:'不可转发的相对时间',
    nodes:[{id:'内部编号',kind:'comp',floorStart:0,floorEnd:1}],vars:{key:'内部变量'}};
const provider=overrides=>()=>({apiVersion:1,getHistory:()=>({...history,...overrides})});
const read=overrides=>readBaiBai(provider(overrides),on,ctx,rows);

test('旧配置、损坏开关与未开启的聊天不接触柏宝书',()=>{
    for (const config of [undefined,null,{enabled:'true'},{enabled:1},{enabled:false,limit:0}]) {
        assert.deepEqual(normalizeHistorySettings(config),{enabled:false,limit:30000});
        assert.equal(readBaiBai(()=>assert.fail('不得访问'),config),null);
    }
    assert.deepEqual(normalizeHistorySettings({...on,limit:60000,text:'不保存'}),{enabled:true,limit:60000});
});

test('正文中途有系统楼，取第一条可见消息的真实楼层作为排他截止点',async()=>{
    const command=createController({types:{},context:()=>ctx,input:()=>({value:''}),busy:()=>false,attached:()=>false});
    const state=await command({action:'read',limit:2});
    assert.deepEqual(state.messages.map(m=>m.floor),[2,4]);
    const calls=[];
    const result=readBaiBai(()=>({apiVersion:1,getHistory:args=>{calls.push(args);return history;}}),on,ctx,state.messages);
    assert.deepEqual(calls,[{before:2}]);
    assert.deepEqual(result,{text:history.text,chars:history.text.length,count:1,recent:2,missing:0});
    assert.match(historySummary(result),/最近正文 2 条；未发现摘要缺口/);
});

test('迟加载、重读和接口异常：不用缓存或把底层异常带进界面',()=>{
    let api;
    const current=()=>readBaiBai(()=>api,on,ctx,rows);
    assert.throws(current,/未检测到/);
    api=provider()();
    assert.equal(current().text,history.text);
    api=provider({text:'第二轮更新'})();
    assert.equal(current().text,'第二轮更新');
    api.apiVersion=2;
    assert.throws(current,/不兼容/);
    api={apiVersion:1,getHistory(){throw Error('私密正文');}};
    assert.throws(current,e=>/读取柏宝书失败/.test(e.message) && !e.message.includes('私密正文'));
});

test('换聊天、角色不同、群聊、错误截止点或缺页信息损坏时停止',()=>{
    for (const patch of [{id:'B'},{groupId:'group'},{length:6},{characterName:'另一角色'}])
        assert.throws(()=>read({chat:{...chat,...patch}}),/不一致/);
    for (const patch of [{apiVersion:2},{before:3},{text:null},{nodes:null},{nodes:[{floorEnd:2}]},
        {coverage:{complete:true,missingAiFloors:[1]}},{coverage:{complete:false,missingAiFloors:[3]}}])
        assert.throws(()=>read(patch),/格式有误/);
    assert.throws(()=>readBaiBai(provider(),on,{...ctx,groupId:'group'},rows),/单聊/);
    assert.throws(()=>readBaiBai(provider(),on,ctx,[{floor:-1}]),/楼层/);
});

test('无可见正文使用聊天长度；新聊天或正文从首楼开始时可无摘要',()=>{
    const empty={nodes:[],text:''};
    const allHidden={...ctx,chat:ctx.chat.slice(0,2)};
    const result=readBaiBai(provider({chat:{...chat,length:2}}),on,allHidden,[]);
    assert.equal(result.text,history.text);
    const start=provider({...empty,before:0});
    const initial=readBaiBai(start,on,ctx,[{floor:0}]);
    assert.match(historySummary(initial),/暂无早期摘要/);
    const first=readBaiBai(provider({...empty,before:0,chat:{...chat,length:0}}),on,{...ctx,chat:[]},[]);
    assert.equal(first.recent,0);
    const opts={actor:'玩家'},template={prefix:[],suffix:[]};
    assert.deepEqual(makeMessages('compose',opts,[],[],template,null,[],first),
        makeMessages('compose',opts,[],[],template));
});

test('部分或全部缺页仍使用可用资料，统计与模型提示均明确不完整',()=>{
    for (const extra of [{},{text:'',nodes:[]}]) {
        const result=read({...extra,coverage:{complete:false,missingAiFloors:[0]}});
        assert.match(historySummary(result),/1 条角色回复缺少摘要/);
        const prompt=makeMessages('compose',{actor:'玩家'},rows,[],{prefix:[],suffix:[]},null,[],result);
        assert.match(prompt[1].content,/1 条早期角色回复缺少摘要/);
        assert.ok(prompt[2].content.includes('向北走。'));
    }
});

test('摘要长度边界精确，超出不截断且提示不含原文',()=>{
    const get=n=>readBaiBai(provider({text:'秘'.repeat(n)}),{...on,limit:12000},ctx,rows);
    assert.equal(get(12000).chars,12000);
    assert.throws(()=>get(12001),e=>/12001 字符.*超过 12000/.test(e.message) && !e.message.includes('秘'));
});

test('四类任务只加一个早期摘要背景，保留预设、最近正文、世界书及最后任务，代写不附私聊',()=>{
    const opts={actor:'玩家'},notes=[{role:'user',text:'私下想法'}];
    const template={prefix:[{role:'system',content:'风格'}],suffix:[{role:'system',content:'结尾'}]};
    const books=[{世界书:'地图',条目:[{正文:'山谷'}]}];
    for (const kind of ['discuss','plan','schedule','compose']) {
        const args=[kind,opts,rows,notes,template,null,books];
        const base=makeMessages(...args);
        const added=makeMessages(...args,read());
        const [memory]=added.splice(2,1);
        assert.equal(memory.role,'user');
        assert.ok(memory.content.includes(history.text));
        assert.doesNotMatch(memory.content,/内部编号|内部变量|不可转发|fixture.png/);
        assert.deepEqual(added,base);
        if (['schedule','compose'].includes(kind)) assert.doesNotMatch(JSON.stringify(added),/私下想法/);
    }
});

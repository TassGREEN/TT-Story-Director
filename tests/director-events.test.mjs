import test from 'node:test';
import assert from 'node:assert/strict';
import {eventTitle,eventList,moveEvent,checkDirection} from '../director/events.js';
import {signature,checkPlan,arrange} from '../director/outline.js';
import {deleteRound} from '../director/plan-actions.js';
import {brief,pendingContext,propose} from '../director/dialogue.js';
import {makeMessages,parseOutput} from '../director/prompt.js';

const opts={actor:'作者',direction:'桥边相遇就停',requirements:'不拆信',rounds:2};
const shared={arc:'一起破案，最后才知谁写的信',worldSettings:{mode:'off'},historySettings:{enabled:true}};
const steps=[{goal:'招呼',message:'他站在岸边。'},{goal:'试探',message:'他晃了晃手里的信。'}];
const plan={steps,done:1,signature:signature(opts)};
const legacy={...opts,messages:[{role:'user',text:'旧讨论'}],note:'未发送',draft:'自写的台词',plan,agreedRounds:2};
const signal=new AbortController().signal;
const fail=()=>assert.fail('unexpected call');

test('旧版只有大纲时仍可续跑；添加长线要重排，删除候选不能绕过失效检查',async()=>{
    assert.equal(signature({...opts,arc:'   '}),JSON.stringify(['作者','桥边相遇就停','不拆信',2]));
    checkPlan(plan,opts);
    const target={...opts,...shared};
    assert.throws(()=>checkPlan(plan,target),/重/);
    const next=await arrange(plan,target,4096,stage=>{
        assert.equal(stage.起始轮,2);
        assert.equal(stage.结束轮,2);
        return [{...steps[1],round:2}];
    },signal);
    assert.equal(next.done,1);
    assert.deepEqual(next.steps[0],steps[0]);
    checkPlan(next,target);
    const shorter=deleteRound({...next,done:0},1);
    checkPlan(shorter,{...target,rounds:1});
    assert.throws(()=>checkPlan(shorter,{...target,arc:'另一个目标',rounds:1}),/重/);
    assert.equal(JSON.parse(shorter.signature)[4],shared.arc);
});

test('事件仅保留自己的草稿、讨论和进度，长线与资料选择按同一聊天共用',()=>{
    const before=structuredClone(legacy);
    const fresh=moveEvent({...legacy,...shared},'new');
    assert.equal(fresh.eventId,2);
    assert.deepEqual([fresh.direction,fresh.requirements,fresh.note,fresh.draft,fresh.anchor],['','','','','']);
    assert.deepEqual([fresh.plan,fresh.messages,fresh.agreedRounds],[null,[],null]);
    assert.equal(fresh.actor,opts.actor);
    assert.equal(fresh.rounds,'10');
    assert.deepEqual(fresh.historySettings,shared.historySettings);
    assert.equal(fresh.otherEvents[0].arc,undefined);
    const again=moveEvent({...fresh,arc:'改变远景',direction:'第二段',actor:'乙',draft:'乙的台词'},'open',1);
    for (const k of Object.keys(before)) assert.deepEqual(again[k],before[k]);
    assert.equal(again.arc,'改变远景');
    assert.deepEqual(eventList(again).map(e=>e.eventId),[1,2]);
    const left=moveEvent(again,'remove');
    assert.equal(left.draft,'乙的台词');
    assert.equal(left.actor,'乙');
    assert.equal(left.arc,'改变远景');
    assert.deepEqual(left.otherEvents,[]);
    assert.deepEqual(legacy,before);
    assert.throws(()=>moveEvent(left,'remove'));
});

test('事件编号、记录损坏、待确认、空白和容量上限：整次拒绝，不丢旧记录',()=>{
    assert.equal(eventTitle({direction:' 第一行 \n不显示'}),'事件 1 · 第一行');
    assert.equal(eventTitle({eventId:2,direction:''}),'事件 2 · 未写大纲');
    assert.match(eventTitle({direction:'字'.repeat(200)}),/^事件 1 · 字{28}…$/);
    for(const bad of [{eventId:1},{eventId:-2},{eventId:2,otherEvents:[]},{eventId:2,messages:[null]},
        {eventId:2,plan:{...plan,pending:{}}},{eventId:2,offer:{}}])
        assert.throws(()=>eventList({otherEvents:[{direction:'旧',...bad}]}),/不完整/);
    for(const action of ['new','open','remove']) {
        assert.throws(()=>moveEvent({...legacy,plan:{...plan,pending:{}}},action),/核对/);
        assert.throws(()=>moveEvent({...legacy,offer:{}},action),/待定/);
    }
    assert.throws(()=>moveEvent(legacy,'open',42));
    assert.throws(()=>moveEvent({arc:'只有长线'},'new'),/空白/);
    let data=legacy;
    for(let i=2;i<=30;i++) data={...moveEvent(data,'new'),direction:'片段 '+i};
    assert.equal(eventList(data).length,30);
    assert.throws(()=>moveEvent(data,'new'),/30/);
    assert.equal(moveEvent(data,'open',1).draft,legacy.draft);
});

test('讨论、提炼、编排、临场代写只收到两层和当前事件所需材料',()=>{
    const settings={...opts,...shared,otherEvents:[legacy],note:'草稿秘密',rules:{general:'自定义总则'}};
    for(const kind of ['discuss','plan','schedule','compose']) {
        const result=makeMessages(kind,settings,[],[{role:'user',text:'本事件商量'}],{prefix:[],suffix:[]});
        const body=JSON.stringify(result);
        assert.doesNotMatch(body,/旧讨论|草稿秘密|自写的台词|未发送的讨论/);
        assert.match(result[0].content,/自定义总则/);
        assert.match(result[0].content,/不是已发生/);
        const intent=JSON.parse(result.at(-1).content.split('\n')[0]);
        assert.deepEqual([intent.长线剧情,intent.当前事件],[shared.arc,opts.direction]);
        assert.equal(body.includes('本事件商量'),kind==='discuss' || kind==='plan');
        if(kind==='plan') assert.match(result.at(-1).content,/"arc".*"outline"/);
    }
    assert.doesNotThrow(()=>checkDirection({direction:''}));
    assert.throws(()=>checkDirection({arc:'未来',direction:'  '}),/当前事件/);
});

test('提案两层分别继承，不接受清空、越过待核实轮次或修改已完成的候选',async()=>{
    const active=brief({...opts,...shared},2);
    const answer=parseOutput('plan','{"action":"brief","outline":"面馆碰头"}');
    const first=await propose(answer,active,null,null,fail);
    assert.equal(first.spec.arc,shared.arc);
    assert.equal(first.spec.direction,'面馆碰头');
    assert.equal(pendingContext(first).当前事件,first.spec.direction);
    const second=await propose({action:'brief',arc:'新长线'},active,null,first,fail);
    assert.equal(second.spec.arc,'新长线');
    assert.equal(second.spec.direction,'面馆碰头');
    assert.equal(pendingContext(second).长线剧情,'新长线');
    for (const fields of [{arc:' '},{outline:''},{arc:23},{arc:'字'.repeat(10001)},{rounds:51}])
        await assert.rejects(propose({action:'brief',...fields},active,null,first,fail));
    assert.equal(await propose({action:'brief'},active,null,null,fail),null);
    await assert.rejects(propose(answer,active,{...plan,pending:{}},null,fail),/人工/);
    const current={...plan,signature:signature(active)};
    const edit={action:'edit',steps:[{round:2,goal:'新目标',message:'他轻轻点了点头。'}]};
    const revised=await propose(edit,active,current,{plan:current,spec:opts},fail);
    assert.equal(revised.spec.arc,shared.arc);
    assert.deepEqual(revised.changed,[2]);
    assert.deepEqual(revised.plan.steps[0],steps[0]);
    await assert.rejects(propose({...edit,steps:[{...edit.steps[0],round:1}]},active,current,null,fail),/未发/);
    assert.equal(active.direction,opts.direction);
    assert.equal(current.steps[1].goal,'试探');
});

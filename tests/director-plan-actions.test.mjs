import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePending, deleteRound } from '../director/plan-actions.js';
import { signature, checkPlan, turnContext } from '../director/outline.js';

const opts={actor:'玩家',direction:'故事',requirements:'',rounds:4};
function fixture() {
    return {signature:signature(opts),done:1,steps:[
        {goal:'已完成',message:'第一轮',sent:'第一轮',reply:'回应'},
        {goal:'第二轮',message:'第二轮'},
        {goal:'第三轮',message:'第三轮'},
        {goal:'第四轮',message:'第四轮'},
    ],pending:{line:'第二轮实发',count:5}};
}
test('无法匹配时仍可人工确认，保留历史和计划',()=>{
    const old=fixture(),next=resolvePending(old,'complete',[]);
    assert.equal(next.done,2);
    assert.equal(next.steps.length,4);
    assert.equal(next.pending,undefined);
    assert.equal(next.steps[1].manual,true);
    assert.equal(next.steps[1].sent,'');
    assert.match(next.steps[1].reply,/人工确认/);
    assert.equal(old.done,1);
    assert.ok(old.pending);
    assert.equal(next.steps[0],old.steps[0]);
    checkPlan(next,opts);
    assert.equal(turnContext(next,2).本轮,3);
});
test('匹配时保存真实正文，不把错误或另一轮回复当作回应',()=>{
    const old=fixture(),user={role:'user',floor:5,text:'第二轮实发'},assistant={role:'assistant',floor:6,text:'真实回复'};
    const next=resolvePending(old,'complete',[user,assistant,{role:'user',floor:7,text:'其他'},{role:'assistant',floor:8,text:'其他回复'}]);
    assert.equal(next.steps[1].sent,'第二轮实发');
    assert.equal(next.steps[1].reply,'真实回复');
    assert.match(resolvePending(old,'complete',[user,{...assistant,text:'API 错误'}]).steps[1].reply,/人工确认/);
});
test('保留本轮只解除待确认，不增加进度',()=>{
    const old=fixture(),next=resolvePending(old,'retry');
    assert.equal(next.done,1);
    assert.deepEqual(next.steps,old.steps);
    assert.equal(next.pending,undefined);
    checkPlan(next,opts);
});
test('跳过待确认轮次并同步总数，后续候选自动前移',()=>{
    const old=fixture();
    assert.throws(()=>deleteRound(old,1),/待确认/);
    const next=deleteRound(resolvePending(old,'retry'),1);
    assert.equal(next.done,1);
    assert.equal(next.steps.length,3);
    assert.equal(next.steps[1].goal,'第三轮');
    checkPlan(next,{...opts,rounds:3});
    assert.equal(turnContext(next,1).本轮目标,'第三轮');
});
test('可删除未来轮次，但不得删除完成记录或误解除待确认',()=>{
    const old=fixture();
    assert.throws(()=>deleteRound(old,0),/尚未完成/);
    const next=deleteRound(old,2);
    assert.equal(next.pending,old.pending);
    assert.equal(next.steps[2].goal,'第四轮');
    assert.equal(old.steps.length,4);
});
test('删除不应使修改过的大纲看起来已重新编排',()=>{
    const next=deleteRound(resolvePending(fixture(),'retry'),2);
    assert.throws(()=>checkPlan(next,{...opts,direction:'新大纲',rounds:3}),/重新编排/);
});
test('可以删除最后一个未完成轮次；保留完成记录',()=>{
    const old=resolvePending(fixture(),'complete');
    const next=deleteRound(deleteRound(old,3),2);
    assert.equal(next.steps.length,next.done);
    assert.throws(()=>checkPlan(next,{...opts,rounds:2}),/已跑完/);
    const empty=deleteRound({signature:signature({...opts,rounds:1}),done:0,steps:[{goal:'唯一',message:'候选'}]},0);
    assert.equal(empty.steps.length,0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessions,userText } from '../sessions.js';
import {attachedNotes} from '../sessions-branch.js';

const at=n=>new Date(1_700_000_000_000+n*1000).toISOString();
const text=value=>({type:'text',text:value});
function message(seq,runId,role,...parts) {
    return {seq,runId,createdAt:at(seq),message:{role,parts:parts.map(p=>typeof p==='string'?text(p):p)}};
}
function fake(memory) {
    let serial=0;
    const rooms=new Map(),streams=new Map(),journal=new Map(),sent=[],cancelled=[];
    function room(id,messages=[]) {
        const item={session:{id,title:id,createdAt:at(0)},messages,activeRun:null};
        if(id.startsWith('new-') && memory) item.session.title=null;
        rooms.set(id,item);
        return item;
    }
    const launch=(sessionId,body)=>{
        const runId='r'+ ++serial;
        const data=rooms.get(sessionId);
        if (body) {
            sent.push({sessionId,text:body});
            data.messages.push(message(data.messages.length+1,runId,'user',body));
        }
        return data.activeRun={sessionId,runId,status:'calling_model',createdAt:at(data.messages.length+1)};
    };
    const read=async({sessionId,beforeSeq=Infinity,limit})=>{
        const {session,messages,activeRun}=rooms.get(sessionId);
        const all=messages.filter(m=>m.seq<beforeSeq);
        const page=all.slice(-limit);
        return {session,activeRun,messages:page,lastSeq:messages.at(-1)?.seq??0,
            nextBeforeSeq:all.length>limit?page[0].seq:null};
    };
    const agent={
        sessions:{
            list:async()=>({sessions:[...rooms.values()].map(r=>r.session),activeRuns:[...rooms.values()].map(r=>r.activeRun).filter(Boolean)}),
            create:async()=>({session:room('new-'+rooms.size).session}),
            send:async({sessionId,text})=>launch(sessionId,text),
            compact:async({sessionId})=>launch(sessionId),
            rename:async({sessionId,title})=>{
                const item=rooms.get(sessionId);
                item.session={...item.session,title};
                return {session:item.session};
            },
            read,
        },
        cancel:async runId=>{cancelled.push(runId);},
        readEvents:async({runId})=>({events:journal.get(runId)??[]}),
        subscribe(runId,callback,{afterSeq,onError}) {
            const item={callback,afterSeq,onError};
            streams.set(runId,item);
            return ()=>{item.closed=true;};
        },
        subscribeLiveProjection(runId,callback) {
            const item=streams.get(runId);
            item.live=callback;
            return ()=>{item.liveClosed=true;};
        },
    };
    function emit(runId,type,payload={}) {
        const events=journal.get(runId)??[];
        const event={type,payload,runId,seq:events.length+1};
        events.push(event); journal.set(runId,events);
        streams.get(runId)?.callback(event);
    }
    const changes=[];
    const ctrl=createSessions(agent,s=>changes.push({id:s.id,phase:s.phase}),memory);
    return {agent,ctrl,state:ctrl.state,rooms,room,changes,streams,sent,cancelled,emit,launch};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('共享笔记仅在第一条带入，退到其他会话仍能检查终态一次；浏览历史和压缩不触发',async()=>{
    const first=[],completed=[];
    const {room,ctrl,state,sent,rooms,emit}=fake({
        firstTurn:async excluded=>{first.push(excluded);return '资料快照 · '+first.length;},
        summarize:async(...args)=>completed.push(args),
    });
    room('history',[message(1,'old','user','从前的问题'),message(2,'old','assistant','从前的答复')]);
    await ctrl.refresh();
    await ctrl.select('history');
    await ctrl.select(null);
    assert.deepEqual(completed,[]);
    const run=await ctrl.send('第一次');
    const id=state.id;
    assert.equal(userText(state.messages[0]),'第一次');
    assert.equal(attachedNotes(state.messages[0]),'资料快照 · 1');
    assert.equal(rooms.get(id).session.title,'第一次');
    const data=rooms.get(id);
    data.messages.push(message(2,run.runId,'assistant','第一答'));
    data.activeRun=null;
    emit(run.runId,'run_completed');
    await flush();
    await ctrl.refresh();
    assert.deepEqual(completed,[[id,run.runId]]);
    const second=await ctrl.send('第二次');
    assert.equal(sent.at(-1).text,'第二次');
    await ctrl.select('history');
    data.messages.push(message(4,second.runId,'assistant','第二答'));
    data.activeRun=null;
    await ctrl.refresh();
    await ctrl.refresh();
    assert.deepEqual(completed,[[id,run.runId],[id,second.runId]]);
    assert.equal(state.id,'history');
    const compact=await ctrl.compact();
    rooms.get('history').activeRun=null;
    emit(compact.runId,'run_completed');
    await flush();
    assert.equal(completed.length,2);
    await ctrl.select(id);
    const branch=await ctrl.branch(3,'改问');
    assert.notEqual(state.id,id);
    assert.equal(userText(state.messages[0]),'改问');
    assert.equal(attachedNotes(state.messages[0]),'资料快照 · 2');
    assert.equal(rooms.get(state.id).session.title,'改问');
    assert.match(sent.at(-1).text,/第一次.*第一答/);
    assert.doesNotMatch(sent.at(-1).text,/资料快照 · 1|第二答/);
    assert.deepEqual(first,[id,id]);
    rooms.get(state.id).activeRun=null;
    emit(branch.runId,'run_failed');
    await flush();
    assert.equal(completed.length,2);
    ctrl.dispose();
});

test('送出后仅终态检查，不因后台摘要失败重发或在切换时串入别的会话',async()=>{
    const gate=Promise.withResolvers();
    let calls=0;
    const {ctrl,state,sent,rooms,room,emit}=fake({
        firstTurn:()=>gate.promise,summarize:async()=>{calls++;throw Error('independent error');},
    });
    room('elsewhere');
    const action=ctrl.send('刚创建');
    await flush();
    const id=state.id;
    await ctrl.select('elsewhere');
    gate.resolve('仅给新会话的笔记');
    const run=await action;
    assert.equal(sent.length,1);
    assert.equal(sent[0].sessionId,id);
    rooms.get(id).activeRun=null;
    emit(run.runId,'run_completed');
    await ctrl.refresh();
    await flush();
    assert.equal(calls,1);
    assert.equal(sent.length,1);
    assert.equal(state.id,'elsewhere');
    assert.equal(state.messages.length,0);
    assert.equal(state.error,'');
    ctrl.dispose();
});

test('切走后清理后台任务标记，不拉取其他会话正文，空闲后停止轮询',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const {agent,ctrl,state,rooms}=fake();
    await ctrl.send('第一问');
    const id=state.id;
    await ctrl.select(null);
    let calls=0,reads=0;
    const list=agent.sessions.list;
    agent.sessions.list=async()=>{calls++;return list();};
    agent.sessions.read=async()=>{reads++;throw Error('不应读正文');};
    assert.equal(state.activeRuns.length,1);
    rooms.get(id).activeRun=null;
    t.mock.timers.tick(4100);
    await flush();
    assert.equal(state.activeRuns.length,0);
    t.mock.timers.tick(8200);
    await flush();
    assert.equal(calls,1);
    assert.equal(reads,0);
    ctrl.dispose();
});

test('首发才建会话；受理回执丢失核对一次，拒绝重复发送且不公开宿主错误',async()=>{
    const {ctrl,agent,state,sent,rooms}=fake();
    await ctrl.refresh();
    await ctrl.select(null);
    await assert.rejects(ctrl.send('   '),/填写/);
    assert.equal(rooms.size,0);
    const send=agent.sessions.send;
    agent.sessions.send=async input=>{ await send(input); throw Error('sensitive provider response'); };
    await assert.rejects(ctrl.send('你好'),/没有自动重发/);
    assert.equal(state.id,'new-0');
    assert.equal(state.active.runId,'r1');
    assert.equal(userText(state.messages[0]),'你好');
    assert.doesNotMatch(state.error,/sensitive/);
    await assert.rejects(ctrl.send('再次发送'),/任务结束/);
    assert.equal(sent.length,1);
});

test('只显示正文，正式消息按 origin 接替流式预览；取消由终态事件确认',async()=>{
    const {ctrl,state,streams,cancelled,emit,rooms}=fake();
    const handle=await ctrl.send('开始');
    const s=streams.get(handle.runId);
    const response={invocationId:'root',invocationExitPolicy:'reply_allowed',round:2,text:'答复',reasoning:'private'};
    s.live({type:'responseReplace',response});
    s.live({type:'responseAppend',invocationId:'root',text:'一',reasoning:'secret'});
    assert.equal(state.live,'答复一');
    s.live({type:'responseReplace',response:{...response,text:'<think>隐藏</think>已重试',attempt:2}});
    assert.equal(state.live,'已重试');
    emit('r1','model_request_created',{context:{tokens:22,point:128}});
    assert.deepEqual(state.usage,{tokens:22,point:128});
    rooms.get(state.id).messages.push({...message(2,'r1','assistant','正式答案'),origin:{invocationId:'root',round:2}});
    emit('r1','session_message_appended',{seq:2});
    await flush();
    s.live({type:'snapshot',responses:[response]});
    assert.equal(state.live,'');
    s.live({type:'responseReplace',response:{...response,round:3}});
    assert.equal(state.live,'答复');
    await ctrl.cancel();
    assert.deepEqual(cancelled,['r1']);
    assert.equal(state.active.runId,'r1');
    assert.equal(state.phase,'正在停止');
    rooms.get(state.id).activeRun=null;
    emit('r1','run_cancelled');
    await flush();
    assert.equal(state.phase,'已停止');
    assert.equal(state.active,null);
    assert.equal(state.live,'');
    assert(s.closed && s.liveClosed);
});

test('切换期间延迟抵达的历史、实时预览和终态都不能串入新会话',async()=>{
    const {ctrl,agent,state,room,launch,streams,cancelled,emit}=fake();
    room('a');room('b',[message(1,'old','user','属于乙')]);
    launch('a','属于甲');
    await ctrl.select('a');
    const old=streams.get('r1');
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    const read=agent.sessions.read;
    agent.sessions.read=async input=>{
        if (input.sessionId==='a') {started.resolve();await release.promise;}
        return read(input);
    };
    const first=ctrl.refresh();
    await started.promise;
    await ctrl.select('b');
    old.live({type:'snapshot',responses:[{invocationId:'a',round:1,invocationExitPolicy:'reply_allowed',text:'迟到'}]});
    emit('r1','status_changed',{status:'dispatching_tool'});
    release.resolve();
    await first;
    assert.equal(state.id,'b');
    assert.equal(userText(state.messages[0]),'属于乙');
    assert.equal(state.live,'');
    assert.equal(state.active,null);
    assert.deepEqual(cancelled,[]);
    await ctrl.select('a');
    assert.equal(state.active.runId,'r1');
    assert.equal(state.phase,'调用工具');
    assert.equal(streams.get('r1').afterSeq,1);
    ctrl.dispose();
    await flush();
    assert(streams.get('r1').closed && streams.get('r1').liveClosed);
});

test('分页、重命名、后台多页增量与压缩失败不丢历史',async()=>{
    const {ctrl,room,state,emit}=fake();
    const rows=Array.from({length:65},(_,i)=>message(i+1,'old','user','行'+i));
    const a=room('a',rows);
    await ctrl.refresh();
    await ctrl.select('a');
    assert.equal(state.messages.length,50);
    assert.equal(state.hasOlder,true);
    for(let i=66;i<=198;i++) rows.push(message(i,'old','assistant','答'+i));
    await ctrl.refresh();
    assert.equal(state.messages.length,183);
    await ctrl.older();
    assert.equal(state.hasOlder,false);
    assert.deepEqual(state.messages.map(m=>m.seq),Array.from({length:198},(_,i)=>i+1));
    await ctrl.rename('  试验  ');
    assert.equal(state.list[0].title,'试验');
    await assert.rejects(ctrl.rename('名'.repeat(121)),/120/);
    const run=await ctrl.compact();
    a.activeRun=null;
    emit(run.runId,'run_failed');
    await flush();
    assert.equal(state.phase,'运行失败');
    assert.equal(state.messages.length,198);
});

test('分支只带目标之前完整的可见问答；新会话不覆盖原始记录，二次编辑不重复嵌套',async()=>{
    const {ctrl,state,room,sent}=fake();
    const all=[
        message(1,'old','user','第一问'),
        message(2,'old','assistant','过程',{type:'toolCall',call:{toolId:'x',arguments:{key:'不要转发'}}}),
        message(3,'old','tool',{type:'toolResult',result:{content:'旧工具'}}),
        message(4,'old','assistant',{type:'reasoning',text:'推理'},'<analysis>不可见</analysis>旧答'),
        {...message(5,'compact','user','压缩摘要'),compaction:{}},
        message(6,'other','user','旧问题'),message(7,'other','assistant','旧回复'),
        message(8,'future','user','未来消息'),
    ];
    room('a',structuredClone(all));
    await ctrl.select('a');
    assert.throws(()=>ctrl.previewBranch(5,'改'),/用户消息/);
    const plan=ctrl.previewBranch(6,'新问题');
    assert.equal(plan.pairs,1);
    assert.equal(plan.truncated,false);
    assert.match(plan.text,/第一问.*旧答/);
    assert.doesNotMatch(plan.text,/过程|不要转发|旧工具|推理|不可见|旧问题|旧回复|未来消息|压缩摘要/);
    await ctrl.branch(6,'新问题');
    assert.equal(state.id,'new-1');
    assert.deepEqual(sent,[{sessionId:'new-1',text:plan.text}]);
    assert.equal(userText(state.messages[0]),'新问题');
    const next=ctrl.previewBranch(1,'再次编辑');
    assert.equal(next.pairs,1);
    assert.equal(next.text,plan.text.replace('新问题','再次编辑'));
    await ctrl.select('a');
    assert.deepEqual(state.messages,all);
});

test('分支有明确限额，超长旧消息不截断拼接，不截断本次用户输入',async()=>{
    const {ctrl,room}=fake();
    const rows=[];
    for(let i=0;i<9;i++) rows.push(message(2*i+1,'x'+i,'user','问'+i),message(2*i+2,'x'+i,'assistant','答'+i));
    rows.push(message(19,'long','user','长消息'),message(20,'long','assistant','文'.repeat(12000)),message(21,'new','user','新'));
    room('a',rows);
    await ctrl.select('a');
    const first=ctrl.previewBranch(19,'新问题');
    assert.equal(first.pairs,6);
    assert(first.truncated);
    assert.doesNotMatch(first.text,/问2|答2/);
    assert.match(first.text,/问3.*答8/);
    const body='试'.repeat(14000);
    assert.deepEqual(ctrl.previewBranch(21,body),{text:body,pairs:0,truncated:true});
});

test('发出后刷新失败仍返回已受理的句柄；并发提交被拦截',async()=>{
    const {ctrl,agent,sent,state}=fake();
    agent.sessions.read=async()=>{throw Error('private');};
    const starting=ctrl.send('开始');
    await assert.rejects(ctrl.send('重复'),/当前操作/);
    const handle=await starting;
    assert.equal(handle.runId,'r1');
    assert.equal(state.active.runId,'r1');
    assert.match(state.error,/读取会话失败/);
    assert.equal(sent.length,1);
});

test('日志比会话尾页领先时主动补取，不漏掉已经发布终态的答复',async()=>{
    const {room,ctrl,state,emit,agent,launch}=fake();
    const a=room('a');
    launch('a','旧问题');
    const read=agent.sessions.read;
    let calls=0;
    agent.sessions.read=async input=>{
        const page=await read(input);
        if (++calls===1) {
            a.messages.push(message(2,'r1','assistant','迟到的回复'));
            a.activeRun=null;
            emit('r1','session_message_appended',{seq:2});
            emit('r1','run_completed');
        }
        return page;
    };
    await ctrl.select('a');
    assert.equal(state.messages.length,2);
    assert.equal(state.phase,'已完成');
    assert.equal(state.active,null);
});

test('未配置模型时不创建空分支或空会话',async()=>{
    const {ctrl,rooms,sent,agent}=fake();
    agent.sessions.profile={load:async()=>({profile:null})};
    await assert.rejects(ctrl.send('你好'),/选择模型/);
    assert.equal(rooms.size,0);
    assert.equal(sent.length,0);
});

test('实时预览断开后仍接收正式答复；日志断开后刷新接续，不重发',async()=>{
    const {ctrl,agent,state,emit,rooms,streams,sent}=fake();
    agent.subscribeLiveProjection=()=>{throw Error('no live channel');};
    await ctrl.send('开始');
    assert.match(state.error,/实时预览/);
    const initial=streams.get('r1');
    emit('r1','status_changed',{status:'dispatching_tool'});
    assert.equal(state.phase,'调用工具');
    initial.onError(Error('interrupted'));
    assert.match(state.error,/重新连接/);
    await ctrl.refresh();
    assert.equal(streams.get('r1').afterSeq,1);
    assert.notEqual(streams.get('r1'),initial);
    rooms.get(state.id).messages.push(message(2,'r1','assistant','完成'));
    rooms.get(state.id).activeRun=null;
    emit('r1','run_completed');
    await flush();
    assert.equal(state.messages.length,2);
    assert.equal(state.phase,'已完成');
    assert.equal(sent.length,1);
});

test('上一轮的终态刷新晚于新一轮受理时不会盖掉新订阅',async()=>{
    const {ctrl,agent,state,rooms,emit,streams}=fake();
    await ctrl.send('第一问');
    const read=agent.sessions.read,wait=Promise.withResolvers();
    rooms.get(state.id).activeRun=null;
    rooms.get(state.id).messages.push(message(2,'r1','assistant','第一答'));
    agent.sessions.read=async input=>{
        const received=await read(input);
        await wait.promise;
        return received;
    };
    emit('r1','run_completed');
    const starting=ctrl.send('第二问');
    await flush();
    const watcher=streams.get('r2');
    assert(watcher);
    wait.resolve();
    await starting;
    assert.equal(state.active.runId,'r2');
    assert.equal(state.messages.length,3);
    assert.equal(watcher,streams.get('r2'));
    assert(!watcher.closed);
});

test('首条创建期间切换至其他会话不改变提交目标，也不把用户切回旧视图',async()=>{
    const {ctrl,agent,state,room,sent}=fake();
    room('existing',[message(1,'old','user','已有提问')]);
    const create=agent.sessions.create, release=Promise.withResolvers();
    agent.sessions.create=async()=>{await release.promise;return create();};
    const starting=ctrl.send('发往新建会话');
    await ctrl.select('existing');
    release.resolve();
    const handle=await starting;
    assert.equal(handle.sessionId,'new-1');
    assert.equal(state.id,'existing');
    assert.equal(state.active,null);
    assert.equal(userText(state.messages[0]),'已有提问');
    assert.deepEqual(sent,[{sessionId:'new-1',text:'发往新建会话'}]);
});

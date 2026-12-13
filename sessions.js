import { preview, visibleText, withNotes, initialTitle } from './sessions-branch.js';
export { userText } from './sessions-branch.js';

const PAGE=50;
const PHASE={
    created:'已受理',initializing_workspace:'准备工作区',assembling_context:'整理上下文',
    calling_model:'生成中',compacting_context:'压缩上下文',dispatching_tool:'调用工具',
    applying_workspace_patch:'修改工作区',awaiting_host_commit:'等待保存',finishing:'收尾中',
    cancelling:'正在停止',completed:'已完成',partial_success:'部分完成',cancelled:'已停止',
    failed:'运行失败',interrupted:'运行中断',
};
const ENDED=new Map(['completed','partial_success','cancelled','failed'].map(s=>['run_'+s,s]));

class Notice extends Error {}
function problem(error,fallback) {
    if (error instanceof Notice) return error;
    const code=String(error?.code??'')+' '+String(error?.message??error);
    const known=[
        [/session_profile_missing|profile_required/,'请先在 A 抽屉为应用内助手选择模型并保存配置。'],
        [/session_busy|already.*active/,'该会话还有任务在运行，请等它结束。'],
        [/nothing_to_compact/,'暂时没有可压缩的较早内容。'],
        [/context_full|context_overflow/,'上下文已满，请压缩历史或新建分支。'],
        [/session_(not_found|missing)/,'会话不存在，请刷新目录。'],
        [/compaction_failed/,'未能压缩上下文，请检查模型或预设。'],
    ];
    // Native errors can contain provider responses; never echo them into the panel.
    return new Notice(known.find(([pattern])=>pattern.test(code))?.[1] ?? fallback);
}

function merge(older,newer) {
    return [...new Map([...older,...newer].map(item=>[item.seq,item])).values()].sort((a,b)=>a.seq-b.seq);
}

function applyEvents(run,events) {
    for (const {runId,type,seq,payload} of events) {
        if ((runId && runId!==run.id) || seq<=run.seq) continue;
        run.seq=seq;
        if (type==='session_message_appended') run.last=Math.max(run.last,payload?.seq??0);
        if (type==='status_changed') run.status=payload?.status??run.status;
        if (ENDED.has(type)) run.end=ENDED.get(type);
        const context=type==='model_request_created'?payload?.context:
            type==='context_compacted'?{tokens:payload?.tokensAfter,point:payload?.point}:null;
        if (Number.isSafeInteger(context?.tokens) && context.tokens>=0 &&
            Number.isSafeInteger(context.point) && context.point>0)
            run.usage={tokens:context.tokens,point:context.point};
    }
}

function liveUpdate(responses,update) {
    function replace({invocationId,invocationExitPolicy,round,text}) {
        if (invocationExitPolicy==='reply_allowed') responses.set(invocationId,{round,text});
    }
    if (update.type==='snapshot') {
        responses.clear();
        for (const item of update.responses) replace(item);
    } else if (update.type==='responseReplace') replace(update.response);
    else if (update.type==='responseRemove') responses.delete(update.invocationId);
    else if (update.type==='responseAppend') {
        const item=responses.get(update.invocationId);
        if (item) item.text+=update.text??'';
    }
}

function liveText(subscription,messages) {
    if (!subscription) return '';
    const text=[];
    for (const [id,{round,text:body}] of subscription.responses) {
        const saved=messages.some(m=>m.runId===subscription.id && m.message.role==='assistant' &&
            m.origin?.invocationId===id && m.origin?.round===round);
        if (!saved) text.push(visibleText(body));
    }
    return text.join('\n');
}

function sessionView(id) {
    return {id,cursor:null,pull:null,again:false,run:null,loading:0,version:0};
}

export function createSessions(agent,onChange=()=>{},memory) {
    const state={list:[],id:null,messages:[],hasOlder:false,active:null,activeRuns:[],
        busy:false,live:'',phase:'',usage:null,error:''};
    let view=sessionView(null), watcher=null, disposed=false, writing=false, directoryVersion=0;
    let directoryTimer=null;
    // Only runs accepted through this workbench can schedule a checkpoint.
    // Watching the directory also covers switching away before a run ends.
    const submitted=new Map();
    const current=v=>!disposed && v===view;
    // Switching sessions detaches the old content stream. Keep only the
    // running markers current, without opening any background conversation.
    function checkBackground() {
        const needed=!disposed && (state.activeRuns.some(h=>h.sessionId!==state.id) ||
            [...submitted.values()].some(h=>h.runId!==state.active?.runId));
        if (!needed) {
            clearTimeout(directoryTimer);
            directoryTimer=null;
        } else if (directoryTimer===null) {
            directoryTimer=setTimeout(async()=>{
                try {await directory();} catch { /* transient directory failure */ }
                directoryTimer=null;
                checkBackground();
            },4000);
            directoryTimer.unref?.();
        }
    }
    function publish(patch={}) {
        if (disposed) return;
        Object.assign(state,patch);
        if ('activeRuns' in patch || 'id' in patch) checkBackground();
        state.busy=writing || view.loading>0;
        state.live=liveText(watcher,state.messages);
        // Display faults must never make a successful native send appear unaccepted.
        try { onChange(state); }
        catch { console.error('[TT-Workbench] 会话界面刷新失败。'); }
    }
    function check() {
        if (disposed) throw new Notice('工作台已关闭。');
        if (!agent?.sessions) throw new Notice('当前 TT 不提供应用内助手接口。');
    }
    function detach() {
        const old=watcher;
        watcher=null;
        for (const off of old?.cleanup??[]) Promise.resolve().then(off).catch(()=>{});
    }
    function switchTo(id) {
        detach();
        view=sessionView(id);
        publish({id,messages:[],hasOlder:false,active:null,usage:null,phase:'',error:''});
        return view;
    }
    function setRun(v,run,active) {
        if (!current(v)) return;
        if(['cancelled','failed'].includes(run.end)) submitted.delete(run.id);
        v.run=run;
        if (!active || watcher?.id!==run.id) detach();
        // Keep the directory stable across events within the same Run.
        let activeRuns=state.activeRuns;
        if (activeRuns.find(h=>h.sessionId===v.id)?.runId!==active?.runId) {
            activeRuns=activeRuns.filter(h=>h.sessionId!==v.id);
            if (active) activeRuns.push(active);
        }
        const status=run.end || (active?run.status:'interrupted');
        const phase=PHASE[status] || '运行中';
        if (active!==state.active || activeRuns!==state.activeRuns || phase!==state.phase || run.usage!==state.usage)
            publish({active,activeRuns,phase,usage:run.usage});
        if (active && current(v) && !watcher) watch(v,run);
    }
    function watch(v,run) {
        const own=watcher={id:run.id,cleanup:[],responses:new Map()};
        const owns=()=>current(v) && watcher===own;
        function disconnected() {
            if (!owns()) return;
            detach();
            publish({error:'助手进度订阅断开，请刷新以重新连接。'});
        }
        function lostPreview() {
            if (!owns()) return;
            own.responses.clear();
            publish({error:'实时预览已断开，正式答复仍会在保存后显示。'});
        }
        try {
            own.cleanup.push(agent.subscribe(run.id,event=>{
                if (!owns() || event.seq<=run.seq) return;
                applyEvents(run,[event]);
                setRun(v,run,run.end?null:state.active);
                if (run.end || event.type==='session_message_appended') {
                    void sync(v).catch(()=>{});
                }
                if (run.end) void directory().catch(()=>{});
            },{afterSeq:run.seq,onError:disconnected}));
        } catch { disconnected(); return; }
        try {
            if (owns() && agent.subscribeLiveProjection) own.cleanup.push(agent.subscribeLiveProjection(run.id,update=>{
                if (!owns()) return;
                liveUpdate(own.responses,update);
                publish();
            },{onError:lostPreview}));
        } catch { lostPreview(); }
    }

    async function directory() {
        const turn=++directoryVersion;
        const {sessions,activeRuns}=await agent.sessions.list();
        if(turn!==directoryVersion || disposed) return;
        if(Array.isArray(activeRuns)) {
            for(const [runId,{sessionId}] of submitted) {
                if(activeRuns.some(h=>h.runId===runId)) continue;
                submitted.delete(runId);
                if(sessions.some(row=>row.id===sessionId))
                    void Promise.resolve().then(()=>memory.summarize(sessionId,runId)).catch(()=>{});
            }
        }
        publish({list:sessions,activeRuns:activeRuns??[]});
    }
    async function readPage(v,beforeSeq) {
        const page=await agent.sessions.read({sessionId:v.id,limit:PAGE,...(beforeSeq?{beforeSeq}:{})});
        if (page.session?.id!==v.id || (page.activeRun && page.activeRun.sessionId!==v.id) ||
            (beforeSeq && page.nextBeforeSeq!=null && page.nextBeforeSeq>=beforeSeq))
            throw new Notice('助手返回了不匹配的会话或分页位置。');
        return page;
    }

    async function latest(v) {
        // A page fetched before a new send was accepted cannot settle that newer Run.
        const version=v.version;
        const fresh=()=>current(v) && version===v.version;
        const oldTail=state.messages.at(-1)?.seq;
        const tail=await readPage(v);
        if (!fresh()) return;
        let incoming=tail.messages,cursor=tail.nextBeforeSeq;
        while (oldTail!=null && incoming[0]?.seq>oldTail+1 && cursor!=null) {
            const page=await readPage(v,cursor);
            if (!fresh()) return;
            incoming=merge(page.messages,incoming);
            cursor=page.nextBeforeSeq;
        }
        if (oldTail==null) v.cursor=cursor;
        const messages=merge(state.messages,incoming);
        publish({messages,hasOlder:v.cursor!=null});
        const last=messages.at(-1);
        // A failed compaction may have its own Run but no message.
        const keep=v.run?.createdAt && (!last || Date.parse(v.run.createdAt)>Date.parse(last.createdAt));
        const id=tail.activeRun?.runId ?? (keep?v.run.id:last?.runId);
        if (!id) return;
        const run=v.run?.id===id?v.run:{
            id,seq:0,last:0,usage:null,status:tail.activeRun?.status,createdAt:tail.activeRun?.createdAt,
        };
        if (!run.end && (!watcher || !tail.activeRun) && agent.readEvents) {
            const {events}=await agent.readEvents({runId:id,beforeSeq:Number.MAX_SAFE_INTEGER,limit:100});
            if (!fresh()) return;
            applyEvents(run,events);
        }
        // The journal can overtake the history read. Catch up once per known seq.
        if (run.last>(last?.seq??0) && run.last!==run.caught) {
            run.caught=run.last;
            v.again=true;
        }
        setRun(v,run,run.end?null:tail.activeRun??null);
    }
    function sync(v) {
        if (!current(v) || !v.id) return Promise.resolve();
        if (v.pull) { v.again=true; return v.pull; }
        v.pull=(async()=>{
            try {
                do {v.again=false;await latest(v);} while (current(v) && v.again);
            } catch(err) {
                if (!current(v)) return;
                const error=problem(err,'读取会话失败，请刷新重试。');
                publish({error:error.message});
                throw error;
            } finally { v.pull=null; }
        })();
        return v.pull;
    }
    async function load(v,operation) {
        v.loading++;
        publish({error:''});
        try {return await operation();}
        catch(err) {
            if (!current(v)) return;
            const error=problem(err,'读取应用内助手失败，请刷新重试。');
            publish({error:error.message});
            throw error;
        } finally {
            v.loading--;
            if (current(v)) publish();
        }
    }
    async function refresh() {
        check();
        const v=view;
        await load(v,async()=>{
            await directory();
            await sync(v);
        });
    }
    async function select(id) {
        check();
        if (id!==null && (typeof id!=='string' || !id.trim())) throw new Notice('请选择有效会话。');
        const v=switchTo(id);
        if (id) await load(v,()=>sync(v));
    }
    async function older() {
        check();
        const v=view;
        if (v.cursor==null || v.loading) return;
        await load(v,async()=>{
            const page=await readPage(v,v.cursor);
            if (!current(v)) return;
            v.cursor=page.nextBeforeSeq;
            publish({messages:merge(page.messages,state.messages),hasOlder:v.cursor!=null});
        });
    }
    async function write(operation,fallback) {
        check();
        if (state.busy) throw new Notice('请等当前操作完成。');
        writing=true;
        publish({error:''});
        const v=view;
        try {return await operation(v);}
        catch(err) {
            const error=problem(err,fallback);
            if (current(v)) publish({error:error.message});
            throw error;
        } finally {
            writing=false;
            publish();
        }
    }
    async function start(source,kind,text) {
        if (state.active) throw new Notice('请等当前会话任务结束。');
        if (kind!=='compact' && (typeof text!=='string' || !text.trim())) throw new Notice('请先填写消息。');
        if (kind==='compact' && !source.id) throw new Notice('请先选择要压缩的会话。');
        let target=source,untitled=false;
        if (!source.id || kind==='branch') {
            if (agent.sessions.profile?.load && !(await agent.sessions.profile.load()).profile)
                throw new Notice('请先在 A 抽屉为应用内助手选择模型并保存配置。');
            check();
            const {session}=await agent.sessions.create();
            check();
            if (!session?.id || session.id===source.id) throw new Notice('未能创建独立会话。');
            untitled=!session.title && !session.lastUsedAt;
            directoryVersion++;
            publish({list:[session,...state.list.filter(s=>s.id!==session.id)]});
            target=current(source)?switchTo(session.id):sessionView(session.id);
        }
        const sessionId=target.id;
        let handle;
        try {
            if(kind!=='compact' && memory && (kind==='branch' || !source.id || (!state.messages.length && current(target)))) {
                const notes=await memory.firstTurn(kind==='branch'?source.id:sessionId);
                check();
                const attached=withNotes(text,notes);
                // Only a just-created, untitled Session. Never rename a
                // resumed conversation or let title failure duplicate a send.
                if(attached!==text && untitled && agent.sessions.rename) {
                    try {await agent.sessions.rename({sessionId,title:initialTitle(text)});}
                    catch { /* use TT's automatic title */ }
                    check();
                }
                text=attached;
            }
            handle=kind==='compact' ? await agent.sessions.compact({sessionId})
                : await agent.sessions.send({sessionId,text});
            if (!handle?.runId || handle.sessionId!==sessionId) throw Error('invalid receipt');
        } catch(err) {
            // Acceptance and receipt delivery are separate. Reconcile once; never retry a write.
            const error=problem(err,'未能确认任务是否受理，请先核对助手记录。没有自动重发。');
            if (!disposed) await Promise.allSettled([directory(),sync(target)]);
            if (current(target)) publish({error:error.message});
            throw error;
        }
        if (disposed) return handle;
        if(memory && kind!=='compact') submitted.set(handle.runId,handle);
        if (current(target)) {
            target.version++;
            const run={id:handle.runId,seq:0,last:0,usage:null,status:handle.status,createdAt:handle.createdAt};
            setRun(target,run,handle);
        }
        // Failure to render an accepted Run must not make the caller resubmit the request.
        await Promise.allSettled([directory(),sync(target)]);
        return handle;
    }
    function previewBranch(seq,text) {
        check();
        return preview(state,seq,text);
    }
    return {
        state,refresh,select,older,previewBranch,
        send:text=>write(v=>start(v,'send',text),'无法启动助手，请核对会话。'),
        branch:(seq,text)=>write(v=>start(v,'branch',previewBranch(seq,text).text),'未能创建分支，请核对会话。'),
        compact:()=>write(v=>start(v,'compact'),'压缩任务未启动。'),
        rename:title=>write(async v=>{
            if (!v.id) throw new Notice('请先选择会话。');
            const name=typeof title==='string'?title.trim():'';
            if (!name || [...name].length>120) throw new Notice('会话名称须为 1–120 字。');
            const {session}=await agent.sessions.rename({sessionId:v.id,title:name});
            if (session?.id!==v.id) throw new Notice('未能核对会话名称，请刷新目录。');
            directoryVersion++;
            publish({list:state.list.map(s=>s.id===v.id?session:s)});
        },'重命名未确认，请刷新目录。'),
        cancel:()=>write(async v=>{
            const handle=state.active;
            if (!handle) throw new Notice('本会话没有运行中的任务。');
            await agent.cancel(handle.runId);
            if (current(v) && state.active?.runId===handle.runId) {
                v.run.status='cancelling';
                publish({phase:PHASE.cancelling});
                await sync(v);
            }
        },'未能确认停止状态，请刷新会话。'),
        dispose(){disposed=true;submitted.clear();clearTimeout(directoryTimer);detach();},
    };
}

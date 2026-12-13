import {createSessions,userText} from './sessions.js';
import {renderMessage,loadMarkdown} from './transcript.js';
import {allowed} from './profile.js';
import {toolId,FIX_TOOL,CHECK_TOOL} from './catalog.js';
import {el,div,text,flag,btn,compactBtn,icon,hint,row,spread,empty,search,time,appError} from './elements.js';

export function createAssistant(services,ui) {
    const {api,context,diagnostics}=services;
    const {toast,modal,go,copy}=ui;
    const drafts=new Map();
    const control=createSessions(api.agent,()=>draw(),services.sessionMemory);
    const s=control.state;
    const thread=div('thread'), older=btn('载入更早的消息',()=>task(()=>control.older()),{cls:'more'});
    thread.setAttribute('role','log');
    const welcome=div('welcome');
    const live=div('stream plain');
    const feed=div('feed',div('reading',older,welcome,thread,live));
    feed.dataset.ttSensitive='true';
    const draft=el('textarea','draft');
    draft.rows=2;
    draft.placeholder='给助手发消息，或说说你想排查的问题…';
    draft.setAttribute('aria-label','给应用内助手的消息');
    const send=compactBtn('send','发送消息',submit,'primary send');
    const stop=btn('停止',()=>task(()=>control.cancel()),{cls:'stop',symbol:'stop'});
    const compress=compactBtn('archive','压缩当前会话',compact);
    const usage=text('','usage');
    const phase=text('','phase');
    const config=btn('共享笔记',()=>go('settings','memory'),{cls:'small',symbol:'book'});
    const composer=div('composer',draft,spread(row(config,compress,usage),row(phase,stop,send)));
    composer.dataset.ttSensitive='true';
    const alert=div('notice');
    alert.setAttribute('role','status');
    const title=text('新对话','title');
    const rename=compactBtn('edit','重命名对话',renameChat);
    const badge=flag('');
    const lead=spread(row(title,rename),badge);
    const correction=div('correction-note');
    correction.hidden=true;
    correction.setAttribute('role','status');
    const main=div('assistant',lead,feed,div('editor',correction,alert,composer));
    const openCorrection=()=>go('director','fix');
    let dismissed;
    function correctionState() {
        const state=services.corrections?.view();
        correction.hidden=!state?.id || (!state.busy && (dismissed===state.id || !state.undo.length));
        if(correction.hidden) {correction.replaceChildren();return;}
        const dismiss=()=>{dismissed=state.id;correctionState();};
        correction.replaceChildren(text(state.note,'clip'),btn('查看校正',openCorrection,{cls:'small'}),
            ...(state.stoppable?[btn('停止校正',()=>services.corrections.stop(),{cls:'small'})]:
                !state.busy?[compactBtn('close','收起校正结果',dismiss)]:[]));
    }
    const unwatch=services.corrections?.subscribe(correctionState);
    correctionState();
    const list=div('sessions'), filter=search('搜索对话',()=>drawList());
    const newSession=btn('新对话',()=>choose(null),{symbol:'plus',cls:'newchat'});
    const sidebar=div('history',newSession,filter,list);
    sidebar.dataset.ttSensitive='true';
    let profile,selected,items,lastList,lastActive,starting=false,lastLive='',lastSession=null;
    let loadSeq=0;
    function task(fn) {
        return Promise.resolve().then(fn).catch(e=>toast(appError(e),true));
    }
    async function choose(id) {
        if (s.busy || starting) return;
        if (id===null && s.id===null && draft.value.trim()) {
            if(!await modal.ask({title:'清空未发送的草稿？',body:hint('新对话里已有一份草稿。'),yes:'清空草稿并新建'}))return;
            setDraft('');
        }
        go('chat');
        await task(()=>control.select(id));
        draft.focus();
    }
    function resize() {
        draft.style.height='auto';
        draft.style.height=Math.min(175,Math.max(52,draft.scrollHeight))+'px';
        send.disabled=Boolean(s.busy||starting||!profile||!draft.value.trim());
    }
    function setDraft(value) {
        draft.value=value;
        if (value) drafts.set(s.id,value);else drafts.delete(s.id);
        resize();
    }
    draft.oninput=()=>setDraft(draft.value);
    draft.onkeydown=e=>{
        if (e.key!=='Enter' || e.shiftKey || e.isComposing || e.keyCode===229) return;
        if (!(e.ctrlKey||e.metaKey||(context().shouldSendOnEnter?.()??true))) return;
        e.preventDefault();
        if (!e.repeat) void submit();
    };
    function prefill(value) {
        go('chat');
        setDraft(draft.value.trim()?draft.value+'\n\n'+value:value);
        draft.focus();
    }
    async function submit() {
        if (!draft.value.trim() || s.active || s.busy || starting || !profile) return;
        const original=draft.value,source=s.id;
        starting=true;
        try {
            await control.send(original.trim());
            drafts.delete(source);
            setDraft('');
            diagnostics.record('session_started');
        } catch(e) {
            if (s.id!==source) drafts.delete(source);
            setDraft(original);
            toast(appError(e),true);
        } finally {starting=false;draw();}
    }
    async function branch(entry,editing) {
        if (s.busy || s.active || starting) return;
        if (!profile) return go('settings','api');
        const previous=s.id;
        await task(async()=>{
            const preview=value=>control.previewBranch(entry.seq,value);
            const result=await modal.branch(userText(entry),preview,editing);
            if(!result) return;
            if(previous!==s.id || result.preview!==preview(result.text).text) throw Error('会话已变化，请重新预览。');
            starting=true;
            try {
                await control.branch(entry.seq,result.text);
                diagnostics.record('session_started');
            } catch (e) {
                if (s.id!==previous && !draft.value) setDraft(result.text);
                throw e;
            } finally {starting=false;draw();}
        });
    }
    async function compact() {
        const key=s.id;
        if (await modal.ask({title:'压缩这段助手对话？',body:hint('会调用助手模型整理上下文。原始消息会保留，不影响角色聊天。'),yes:'开始压缩'}))
            if(key===s.id) await task(()=>control.compact());
    }
    async function renameChat() {
        const key=s.id;
        const value=await modal.rename(s.list.find(item=>item.id===key)?.title);
        if (value && key===s.id) await task(()=>control.rename(value));
    }
    function drawList() {
        const q=filter.value.trim().toLowerCase();
        const rows=s.list.filter(v=>!q || (v.title||'未命名').toLowerCase().includes(q)).map(v=>{
            const name=v.title||'未命名';
            const b=btn(name,()=>choose(v.id),{cls:'history-item'});
            b.replaceChildren(icon('chat'),text(name,'clip'),s.activeRuns.some(h=>h.sessionId===v.id)?div('dot'):text(time(v.lastUsedAt||v.createdAt,true),'stamp'));
            b.setAttribute('aria-current',String(v.id===s.id));
            return b;
        });
        list.replaceChildren(...(rows.length?rows:[hint(q?'没有匹配的对话':'还没有助手对话')]));
        lastList=s.list;
        lastActive=s.activeRuns;
    }

    function drawWelcome() {
        const ready=Boolean(profile);
        const count=allowed(profile).length;
        const option=(symbol,title,desc,run)=>{
            const b=btn(title,run,{cls:'quick'});
            b.replaceChildren(icon(symbol),el('strong','',title),hint(desc));
            return b;
        };
        welcome.replaceChildren(div('seal',icon('feather')),el('h1','','想在酒馆里做点什么？'),
            hint(ready?'沿用应用内助手的模型和历史。授权按楼校正后，可以直接指定角色回复进行修改。':'先在原生 A 抽屉选择助手模型。插件管理和诊断无需模型。'),
            div('quick-grid',
                option('edit','按楼校正',allowed(profile).includes(toolId(CHECK_TOOL))?'问“第 37 楼状态栏怎么没了”或点此检查':allowed(profile).includes(toolId(FIX_TOOL))?'也可以直接说“修第 37 楼的格式”':'按 # 楼号检查或修复角色回复',openCorrection),
                option('pulse','排查运行问题','查看错误、事件和请求耗时',()=>go('diagnostics')),
                option('grid','检查插件','核对版本、依赖和启用状态',()=>go('plugins')),
                option('tools',count?'分析环境':'连接助手工具',count?'请助手检查可用接口':'选择助手可以调用的功能',()=>{
                    if(!count)return go('settings',ready?'tools':'api');
                    prefill('请只读检查酒馆的运行状态和已启用插件的异常。区分能确认的事实和需要我配合的地方，不修改任何设置。');
                })));
    }
    function draw() {
        const changed=selected!==s.id;
        if(changed) {
            selected=s.id;
            draft.value=drafts.get(s.id)||'';
            resize();
        }
        if (changed || lastList!==s.list || lastActive!==s.activeRuns) drawList();
        const name=s.list.find(v=>v.id===s.id)?.title||(s.id?'未命名':'新对话');
        title.textContent=name;
        title.title=name;
        rename.hidden=!s.id;
        const working=Boolean(s.active);
        const busy=s.busy||starting;
        if (s.active) lastSession=s.active;
        else if (lastSession) {
            if (lastSession.sessionId===s.id) diagnostics.record('session_ended');
            lastSession=null;
        }
        const changedMessages=items!==s.messages;
        const nearBottom=feed.scrollHeight-feed.scrollTop-feed.clientHeight<86;
        if (changedMessages) {
            const old=items;
            items=s.messages;
            const more=!changed && old?.length && old[0].seq>items[0]?.seq;
            const top=feed.scrollTop,height=feed.scrollHeight;
            older.hidden=!s.hasOlder;
            thread.replaceChildren(...items.map(item=>renderMessage(item,{copy,branch})).filter(Boolean));
            if(more)feed.scrollTop=top+feed.scrollHeight-height;
            else if(nearBottom || changed || !old?.length) feed.scrollTop=feed.scrollHeight;
        }
        welcome.hidden=Boolean(s.messages.length || working || s.busy);
        if(lastLive!==s.live) {
            lastLive=s.live;
            live.textContent=s.live;
            if (nearBottom) feed.scrollTop=feed.scrollHeight;
        }
        live.hidden=!s.live;
        alert.textContent=s.error||'';
        alert.hidden=!s.error;
        phase.textContent=s.phase||(s.busy?'读取中…':'');
        phase.classList.toggle('working',working);
        badge.textContent=profile?'原生助手 · '+allowed(profile).length+' 个工作台工具':profile===null?'待配置模型':'正在读取';
        badge.classList.toggle('green',Boolean(profile));
        usage.textContent=s.usage?Math.round(100*s.usage.tokens/s.usage.point)+'%':'';
        usage.title=s.usage?'已用 '+s.usage.tokens+' / 压缩点 '+s.usage.point+' tokens':'';
        send.hidden=working;
        stop.hidden=!working;
        stop.disabled=busy;
        older.disabled=rename.disabled=newSession.disabled=busy;
        draft.disabled=starting;
        send.disabled=Boolean(busy||!profile||!draft.value.trim());
        compress.disabled=Boolean(busy||working||!s.id||!profile);
        for(const b of thread.querySelectorAll('button.branch')) b.disabled=Boolean(working||busy);
        ui.onRun(s);
    }
    async function refresh() {
        if (s.busy) return;
        const seq=++loadSeq;
        const results=await Promise.allSettled([api.agent?.sessions?.profile.load(),control.refresh()]);
        if (loadSeq!==seq) return;
        profile=results[0].value?.profile??null;
        if (results[0].status==='rejected') toast('未能读取助手配置，请在 A 抽屉核对。',true);
        drawWelcome();
        draw();
    }
    drawWelcome();
    draw();
    void loadMarkdown().then(()=>{items=null;draw();}).catch(()=>{});
    return {main,sidebar,refresh,prefill,control,resize,
        show:()=>{resize();if(feed.scrollTop===0 && !s.hasOlder) feed.scrollTop=feed.scrollHeight;},
        get pending(){return Boolean(starting || s.busy || s.activeRuns.length || drafts.size || draft.value);},
        saved:value=>{loadSeq++;profile=value;drawWelcome();draw();},
        dispose:()=>{loadSeq++;unwatch?.();control.dispose();drafts.clear();}};
}

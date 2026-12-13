import {btn,div,el,flag,hint,row,spread} from './elements.js';
import {NOTE_LIMIT} from './memory/document.js';
import {TURNS,CHARS} from './memory/messages.js';

export function memoryPanel(services,ui,permissions) {
    const memory=services.sessionMemory;
    const id=ui.currentSession?.();
    const state=hint('');
    state.setAttribute('role','status');
    const notes=el('textarea','mono');
    notes.maxLength=NOTE_LIMIT;
    notes.rows=5;
    notes.placeholder='例如：常用扩展、排查习惯、希望助手长期遵循的偏好。不要填写密钥或密码。';
    notes.setAttribute('aria-label','固定笔记 Markdown');
    const counter=hint('');
    const reset=btn('撤销编辑',()=>{delete services.notesDraft;notes.value=info.notes;sync();});
    const save=btn('保存笔记',async()=>act(async()=>{
        const draft=services.notesDraft;
        if(!draft) return;
        await memory.saveNotes(draft.base,draft.text);
        if(draft===services.notesDraft) delete services.notesDraft;
        ui.toast('共享笔记已保存，下次新对话生效。');
    },'未能保存。请检查是否含凭据、篇幅过长，或笔记已在别处修改。'),{cls:'primary'});
    const auto=el('input');
    auto.type='checkbox';
    auto.onchange=()=>act(async()=>{
        const next=auto.checked;
        if(next && !await ui.modal.ask({title:'自动更新助手摘要？',yes:'开启自动摘要',body:div('stack',
            hint('从现在开始，在砚台积累 '+TURNS+' 轮问答或 '+CHARS+' 字后，单独调用助手模型整理一次。可能额外计费。'),
            hint('不会批量处理旧会话，不发送角色聊天和导演私聊。可随时关闭。'))})) return;
        if(!disposed) await memory.automatic(next);
    },'未能确认自动摘要开关，请重新展开核对。');
    const manual=btn('整理本会话',()=>act(async()=>{
        if(!await ui.modal.ask({title:'用助手模型整理这段会话？',yes:'立即整理',body:div('stack',
            hint('会发送已有摘要与此会话最近的可见问答（最多 12000 字），可能额外计费。不会把其他会话或角色聊天一起发过去。'),
            hint('新摘要将替换本会话原有摘要，不改固定笔记和原文。'))}) || disposed) return;
        if(!await memory.summarize(id)) throw Error();
        ui.toast('本会话摘要已更新。');
    },'没有保存新摘要。请确认会话有完整答复、助手连接正常且当前空闲。'),{symbol:'refresh'});
    const remove=btn('删除本会话摘要',()=>act(async()=>{
        const at=info.current.at;
        if(disposed || !await ui.modal.ask({title:'删除本会话摘要？',yes:'删除摘要',danger:true,
            body:hint('不会删除原文，也不会撤回已发送的快照。以后继续聊天达到阈值时可能生成新摘要。')}) || disposed) return;
        await memory.forget(id,at);
        ui.toast('已删除本会话摘要。');
    },'摘要已变化或删除失败，请刷新核对。'),{cls:'small'});
    const summary=el('pre','raw'),current=hint(''),status=flag('');
    const sample=el('pre','raw');
    const preview=el('details','sub-fold',el('summary','','预览新对话会带入的内容'),hint('按已保存的笔记预览，不请求模型。'),sample);
    const editor=div('memory-notes stack',
        spread(el('strong','','固定笔记 · memory.md'),status),
        hint('砚台新对话第一次发送时，带上酒馆概况、固定笔记和最近 3 份摘要。已授权插件清单时包含启用的插件名和版本。固定笔记只由你修改。'),
        div('stack-tight',notes,spread(counter,row(reset,save))),preview,
        div('stack-tight',el('label','row',auto,'分段自动摘要 · 可能额外计费'),
            hint('每个会话新增 '+TURNS+' 轮问答或 '+CHARS+' 字后，用助手模型更新一次。打开或搜索旧会话不补算。')),
        div('stack-tight',current,summary,spread(manual,remove)));
    editor.hidden=true;
    const node=el('details','memory-panel',el('summary','','跨会话记忆 · 共享笔记'),
        div('stack',hint('仅限原生助手会话，不含角色聊天和导演私聊。保存工具选择后直接读取，不逐次弹窗。'),
            permissions,state,editor));
    node.dataset.ttSensitive='true';
    let info,token=0,disposed=false,working=false,unsubscribe;
    preview.ontoggle=async()=>{
        const seq=token;
        sample.textContent='';
        if(!preview.open || !info?.authorized) return;
        sample.textContent='正在读取…';
        try {
            const prose=await memory.firstTurn(null,true);
            if(!disposed && seq===token && preview.open) sample.textContent=prose||'当前不会带入笔记。';
        } catch {if(!disposed && seq===token) sample.textContent='暂时无法预览本机笔记。';}
    };
    function sync() {
        const draft=services.notesDraft,locked=working || !info;
        const conflict=draft && draft.base!==info?.notes;
        if(info) {
            counter.textContent=conflict?'笔记已在其他地方更新，请复制草稿后撤销编辑再合并。':notes.value.length+' / '+NOTE_LIMIT;
            status.textContent=info.authorized?'新对话带入':'未授权摘要';
            status.className='flag '+(info.authorized?'green':'');
            auto.checked=info.auto;
            const selected=info.current;
            current.textContent=selected?'当前会话 · '+selected.title+(info.busy?' · 整理中…':selected.failed?' · 上次整理未完成，请手动整理后恢复自动摘要':''):
                '在左侧选择助手会话后，可查看或手动整理该会话的摘要。';
            summary.textContent=selected?.summary||'尚无摘要';
            summary.hidden=manual.hidden=!selected;
            remove.hidden=!selected?.at;
        }
        notes.disabled=locked;
        save.disabled=locked || !draft || Boolean(conflict);
        reset.disabled=locked || !draft;
        auto.disabled=locked || (!info.authorized && !info.auto);
        preview.hidden=!info?.authorized;
        manual.disabled=locked || !info.authorized || info.busy || !info.current;
        remove.disabled=locked || info.busy || !info.current?.at;
    }
    notes.oninput=()=>{
        if(!info) return;
        const base=services.notesDraft?.base??info.notes;
        if(base===notes.value) delete services.notesDraft;
        else services.notesDraft={base,text:notes.value};
        sync();
    };
    async function act(task,problem) {
        if(working || !info || disposed) return;
        working=true;
        // A checkbox already contains its proposed value when change fires.
        const requested=auto.checked;
        sync();
        auto.checked=requested;
        try {await task();}
        catch {ui.toast(problem,true);}
        finally {working=false;await refresh();}
    }
    async function refresh() {
        if(disposed || !node.open || working) return;
        const seq=++token;
        preview.open=false;
        sample.textContent='';
        try {
            const value=await memory.editor(id);
            if(disposed || token!==seq) return;
            info=value;
            state.textContent=info.authorized?'':'先勾选「查询助手摘要」并保存工具选择，才会在新对话带入笔记。';
            editor.hidden=false;
            const next=services.notesDraft?.text??info.notes;
            if(notes.value!==next) notes.value=next;
            sync();
        } catch {
            if(disposed || token!==seq) return;
            state.textContent='暂时无法读取本机笔记。请检查 TT 扩展存储后再展开。';
            info=null;
            sync();
        }
    }
    function watch() {
        if(disposed || !node.isConnected) return;
        if(!node.open) {
            token++;
            unsubscribe?.();
            unsubscribe=null;
        } else if(!unsubscribe && memory) {
            unsubscribe=memory.subscribe(refresh);
            void refresh();
        }
    }
    node.addEventListener('toggle',watch);
    return Object.assign(node,{show(){node.open=true;watch();},refresh,
        dispose(){disposed=true;token++;unsubscribe?.();}});
}

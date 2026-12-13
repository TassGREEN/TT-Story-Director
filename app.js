import { mountPanel } from './panel.js';
import { createController } from './controller.js';
import { inventory, compilePreset, getPreset } from './preset.js';
import { loadModels, complete, baseUrl } from './api.js';
import { putKey, forgetKey } from './vault.js';
import { makeMessages, parseOutput } from './prompt.js';
import { brief, pendingContext, discussContext, propose } from './dialogue.js';
import { arrange, batchSize, checkPlan, excerpt, signature, turnContext } from './outline.js';
import { presetEditor, renderSteps, showOffer } from './views.js';
import { chatKey, createReader, play, nextLine, previewKey } from './run.js';
import { resolvePending, deleteRound } from './plan-actions.js';
import { normalizeWorldSettings, mountedNames, readGlobalWorldbooks } from './worldbooks.js';
import { HISTORY_LIMITS, normalizeHistorySettings, historySummary, readBaiBai } from './baibai.js';
import { versionDisplay } from './updater.js';

const ns = 'yanDirector:v1:';
function load(key, initial) {
    try { return {...initial, ...JSON.parse(localStorage.getItem(ns+key) || '{}')}; }
    catch { return {...initial}; }
}
function fill(select, entries, value) {
    if (value && !entries.some(([v])=>v===value)) entries.push([value,'已失效，请重新选择']);
    select.replaceChildren(...entries.map(([v,name])=>{
        const o=document.createElement('option'); o.value=v; o.textContent=name; return o;
    }));
    select.value=value;
}
function number(control, min, max, label) {
    const n=Number(control.value);
    if (!Number.isInteger(n) || n<min || n>max) throw Error(label+'请填 '+min+'–'+max+' 的整数。');
    return n;
}
function delay(signal) {
    return new Promise((resolve,reject)=>{
        const stop = ()=>{ clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();}, 1800);
        signal.addEventListener('abort',stop,{once:true});
        if(signal.aborted) stop();
    });
}

export function boot(host, buildParams, updater) {
    const ui=mountPanel();
    const { el, root, mini, tab }=ui;
    const command=createController(host);
    const read=createReader(host.context,command);
    const ctx=host.context;
    const savedHosts=new Set(load('remember',{endpoints:[]}).endpoints);
    let models=[], service='', forgetUntil=0;
    function address() {
        try { return baseUrl(el.url.value); } catch { return ''; }
    }
    function refreshKey() {
        const known=savedHosts.has(address());
        el.key.placeholder=known?'已保存，留空沿用 · 输入可替换':'无需密钥时留空';
        el.keyInfo.textContent=known?'此地址的密钥已加密保存在本机。':'点击保存后，密钥将按 API 地址加密保存在本机。';
        el.forget.hidden=!known;
        forgetUntil=0;
    }
    function showModels(list,current,auto=false) {
        models=[...new Set(list.filter(id=>typeof id==='string' && id.trim()))];
        const selected=models.includes(current) ? current : auto && !current ? models[0] : '';
        fill(el.models,[...models.map(id=>[id,id]),['','手动填写模型 ID…']],selected||'');
        el.models.hidden=!models.length;
        el.modelLabel.htmlFor=models.length?'yd-model-list':'yd-manual-model';
        if (models.length) el.models.parentElement.after(el.model);
        else el.fetch.before(el.model);
        el.model.value=selected||current||'';
        el.model.hidden=Boolean(selected);
        el.models.title=selected||'手动填写模型 ID';
        el.count.textContent=models.length ? '共 '+models.length+' 个模型 · 可在列表末尾选择手动填写' : '填写地址和密钥后点「拉取模型」，也可直接手填。';
        el.fetch.textContent=models.length?'刷新列表':'拉取模型';
    }
    let room='', messages=[], job=null, anchor='', clearUntil=0;
    let plan=null, resetUntil=0, offer=null, agreedRounds=null;
    let updateNeedsReload=false;
    let worldSettings=normalizeWorldSettings();
    let historySettings=normalizeHistorySettings();
    fill(el.historyLimit,HISTORY_LIMITS.map(n=>[String(n),n.toLocaleString('zh-CN')+' 字符'+
        (n===historySettings.limit?'（默认）':'')]),String(historySettings.limit));
    const spec=()=>brief(settings(false),agreedRounds);
    const fields=['note','actor','direction','requirements','rounds','draft'];
    const editor=presetEditor(el,load('rules',{}),save,info);
    function info(text,error=false) {
        el.status.textContent=text;
        el.status.dataset.error=String(error);
    }
    function save(key,data,strict=false) {
        try { localStorage.setItem(ns+key,JSON.stringify(data)); }
        catch {
            if (strict) throw Error('本机存储空间不足，设置未保存。');
            info('本机存储空间不足，设置未保存。',true);
        }
    }
    function remember(strict=false) {
        if (!room) return;
        save(room,{messages:messages.slice(-80), anchor,plan,agreedRounds,offer,worldSettings,historySettings,
            ...Object.fromEntries(fields.map(name=>[name,el[name].value]))},strict);
    }
    function refreshPlan() {
        el.boardBar.hidden=!plan;
        el.recovery.hidden=!plan?.pending || Boolean(job?.inChat);
        el.recoveryRound.textContent=plan?.pending?'第 '+(plan.done+1)+' 轮 · 人工确认':'';
        el.recoveryLine.textContent=plan?.pending?String(plan.pending.line??''):'';
        el.manualLabel.textContent=el.draft.value.trim()?'下一条实发稿 · 按原文发送':'手写下一条（可选）';
        const finished=plan && plan.done===plan.steps.length;
        const changed=plan && plan.signature!==signature({...settings(false),rounds:Number(el.rounds.value)});
        el.progress.textContent=plan?'已完成 '+plan.done+' / '+plan.steps.length+' 轮':'';
        el.arrange.textContent=!plan?'生成逐轮计划':plan.done?'重排剩余轮次':'重新编排';
        el.arrangeInfo.textContent=plan?'保留已完成记录，替换未发候选。':'先排每轮目标和候选，不发送。';
        el.notice.textContent=plan?.pending ? '上轮发送结果未自动核实。请查看主聊天，然后人工确认、保留或跳过本轮；操作本身不会发送消息。'
            :changed?'设定已变，请按新要求重排。'
            :finished?'本段已完成。可增加总轮数继续编排，或清除计划开始新一段。'
            :plan && el.draft.value.trim()?'下一轮将直接使用实发稿；清空后恢复临场改写。':'';
        el.notice.hidden=!el.notice.textContent;
        el.start.textContent=plan?'按计划连跑':'直接连跑';
        if (plan && plan.done && !finished) el.start.textContent='续跑 '+(plan.steps.length-plan.done)+' 轮';
        el.talkOffer.hidden=!offer;
        el.runInfo.textContent=plan?'每轮根据大纲、候选和最新回复调整实发内容。暂停后可编辑或删除未完成轮次，后续轮次自动前移。'
            :'未分轮时直接按大纲代写。每轮发一条，等角色回完再继续。';
    }
    function drawPlan() {
        refreshPlan();
        renderSteps(el.board,plan,()=>{dropOffer();invalidatePreview();remember();refreshPlan();},Boolean(job),removeStep);
    }
    // Save the plan, total, draft and offer atomically; restore in-memory state on failure.
    function applyPlanChange(next,{updateRounds=false,resetDraft=false}={}) {
        const previous={plan,offer,anchor,agreedRounds,messages};
        const rounds=el.rounds.value,draft=el.draft.value,manualOpen=el.manual.open;
        plan=next;
        if (updateRounds) {
            agreedRounds=next?.steps.length||null;
            el.rounds.value=String(agreedRounds||1);
        }
        if (resetDraft || anchor) {
            el.draft.value='';anchor='';el.manual.open=false;
        }
        if (offer) {
            messages=messages.map(m=>m.decision==='待确认'?{...m,decision:'已失效'}:m);
            offer=null;
        }
        try {remember(true);} catch(e) {
            ({plan,offer,anchor,agreedRounds,messages}=previous);
            el.rounds.value=rounds;el.draft.value=draft;el.manual.open=manualOpen;
            throw e;
        }
        if (el.proposal.open) el.proposal.close();
        resetUntil=0;
        if (!plan) el.outline.open=true;
        renderThread();drawPlan();
    }
    function removeStep(index) {
        if (job || !plan || chatKey(ctx())!==room) return;
        try {
            const next=deleteRound(plan,index);
            applyPlanChange(next.steps.length?next:null,{updateRounds:true,resetDraft:index===plan.done});
            info(plan?'已删除第 '+(index+1)+' 轮，剩余 '+(plan.steps.length-plan.done)+' 轮。后续编号已更新，主聊天不变。'
                :'已删除最后一个候选，保留大纲和主聊天。可重新编排。');
        } catch(e) {info(e.message,true);}
    }
    function invalidatePreview() {
        if (anchor) {el.draft.value='';anchor='';el.manual.open=false;}
    }
    function renderThread() {
        const content=document.createDocumentFragment();
        if (!messages.length) {
            const empty=document.createElement('div');
            empty.className='yd-empty';
            empty.textContent='和导演私下聊大纲、轮数和台词。说“就这样排吧”，就能预览整段候选。采用后到「编排与代写」开始。';
            content.append(empty);
        }
        for (const turn of messages) {
            const entry=document.createElement('div'), who=document.createElement('strong');
            entry.className='yd-entry'; entry.dataset.side=turn.role;
            who.textContent=turn.role==='user'?'你':'导演'+(turn.decision?' · '+turn.decision:'');
            entry.append(who,document.createTextNode(turn.text));
            content.append(entry);
        }
        el.thread.replaceChildren(content);
        el.thread.scrollTop=el.thread.scrollHeight;
    }

    function showOptions() {
        el.custom.hidden = el.mode.value!=='custom';
        el.presetInfo.textContent = el.preset.value==='none'
            ? '仅使用上方导演预设。主聊天照常使用自己的预设。'
            : '读取已启用的提示词、宏和常用采样参数。不运行预设脚本，也不切换主预设。';
    }
    function options(mode,preset) {
        const catalog=inventory(ctx());
        fill(el.mode, [['custom','独立 API · OpenAI 兼容'],['current','跟随酒馆当前连接'],
            ...catalog.profiles.map(p=>['profile:'+p.id,'酒馆连接 · '+p.name])],mode);
        fill(el.preset,[['none','仅导演预设 · 不叠加'],['active','跟随当前预设'+(catalog.active?' · '+catalog.active:'')],
            ...catalog.names.map(n=>['preset:'+n,n])],preset);
        showOptions();
    }
    function connection() {
        return { mode:el.mode.value,key:el.key.value.trim(),url:el.url.value.trim(),model:el.model.value.trim(),
            savedFor:savedHosts.has(address())?address():'',
            preset:el.preset.value,defaults:el.defaults.checked,
            tokens:number(el.tokens,256,32768,'输出上限'),depth:number(el.depth,1,12,'上下文条数') };
    }
    async function persistConnection() {
        const { key, savedFor, ...publicData }=connection();
        if (publicData.mode==='custom' && (!publicData.url || !publicData.model))
            throw Error('独立 API 需要地址和模型 ID。');
        const endpoint=publicData.url ? baseUrl(publicData.url) : '';
        if (publicData.mode==='custom' && key) {
            await putKey(endpoint,key);
            savedHosts.add(endpoint);
            save('remember',{endpoints:[...savedHosts]},true);
            el.key.value='';
            refreshKey();
        }
        save('connection',{...publicData,models},true);
    }
    function roomChanged() {
        const key=chatKey(ctx());
        if (room===key && root.dataset.ready) return;
        if (job) cancel('聊天已切换');
        room=key;
        root.dataset.ready='1';
        const data=load(room||'no-chat',{actor:ctx().name1 || '梅洛',rounds:10});
        messages=Array.isArray(data.messages)?data.messages:[];
        for (const name of fields) el[name].value=data[name]??'';
        anchor=data.anchor||'';
        if (el.proposal.open) el.proposal.close();
        plan=Array.isArray(data.plan?.steps) ? data.plan : null;
        agreedRounds=data.agreedRounds??plan?.steps.length??null;
        offer=data.offer??null;
        worldSettings=normalizeWorldSettings(data.worldSettings);
        historySettings=normalizeHistorySettings(data.historySettings);
        renderHistorySettings();
        renderWorldSettings();
        el.worldReadInfo.textContent='';
        resetUntil=0;
        el.outline.open=!plan;
        el.manual.open=Boolean(el.draft.value.trim());
        drawPlan();
        el.room.textContent=room ? (ctx().name2 || '当前聊天')+' · '+JSON.parse(room)[1] : '请先打开一个单聊';
        el.room.title=el.room.textContent;
        el.recent.hidden=true;
        el.recent.textContent='';
        renderThread();
        if (!job) info(room ? '讨论和草稿单独保存在这台设备。' : '请先打开要代写的角色单聊。');
    }
    function open() {
        roomChanged();
        if (!job) {options(el.mode.value,el.preset.value);renderWorldSettings();}
        root.hidden=false; mini.hidden=true;
        el.thread.scrollTop=el.thread.scrollHeight;
    }
    ui.menu.onclick=ui.settings.onclick=el.show.onclick=open;

    function cancel(reason='已暂停') {
        if (!job || job.nonCancelable) return;
        job.reason=reason;
        job.aborter.abort();
        el.stop.disabled=el.pause.disabled=true;
        info(job.inChat ? '暂停已生效，已发出的这轮等待酒馆回完，不再发下一条。' : reason+'，不会继续发送。');
        el.show.textContent='正在暂停';
    }
    function lock(value) {
        root.querySelectorAll('[data-work],input,select,textarea').forEach(node=>node.disabled=value);
        el.stop.disabled=el.pause.disabled=false;
        el.stop.hidden=el.pause.hidden=Boolean(value && job?.nonCancelable);
        el.footer.hidden=!value;
        mini.hidden=!value || !root.hidden;
    }
    function status(label,done=0,total=1) {
        if (!job || job.aborter.signal.aborted) return;
        el.step.textContent=label;
        el.meter.max=total; el.meter.value=done;
        el.show.textContent=label;
        info(label);
    }
    el.pause.onclick=el.stop.onclick=()=>cancel();

    async function work(label,fn,{needsChat=true,running=false,nonCancelable=false}={}) {
        if (job) return;
        if (updateNeedsReload) {info('插件文件已更新，请到「连接与预设 → 插件更新」刷新页面后继续。',true);return;}
        roomChanged();
        if (needsChat && !room) { info('请先打开目标单聊。',true);return; }
        const aborter=new AbortController();
        const current=job={aborter,room,done:0,inChat:false,running,calls:0,nonCancelable};
        lock(true); status(label);
        el.stop.textContent=el.pause.textContent=running?'暂停':'取消';
        const since=Date.now();
        const clock=()=>{ const sec=Math.floor((Date.now()-since)/1000); el.elapsed.textContent=Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'); };
        clock();
        const timer=setInterval(clock,1000);
        try {
            const result=await fn(aborter.signal,current);
            if (!aborter.signal.aborted && result) info(result);
        } catch (e) {
            if (!aborter.signal.aborted) info((running?'已完成 '+current.done+' 轮。':'')+(e?.message||'操作未完成。'),true);
        } finally {
            clearInterval(timer);
            if (aborter.signal.aborted) info((current.reason||'已暂停')+(running?'，已完成 '+current.done+' 轮。':'。'));
            const title=el.status.textContent;
            const isError=el.status.dataset.error==='true';
            job=null; lock(false);
            if (current.running) drawPlan(); else refreshPlan();
            if (current.review && !aborter.signal.aborted && room===current.room && !root.hidden && offer)
                showOffer(el,offer,spec(),plan);
            if (root.hidden && current.room===room && !aborter.signal.aborted)
                globalThis.toastr?.[isError?'warning':'info']?.(title,'故事导演',{escapeHtml:true});
        }
    }

    function settings(validate=true) {
        return {key:room,actor:el.actor.value.trim() || ctx().name1 || '梅洛',
            direction:el.direction.value.trim(),requirements:el.requirements.value.trim(),rules:editor.current(),
            depth:validate?number(el.depth,1,12,'上下文条数'):Number(el.depth.value),
            worldSettings:normalizeWorldSettings(worldSettings),historySettings:normalizeHistorySettings(historySettings)};
    }
    function makeWriter(config, opts) {
        return async (kind,rows,signal,discussion=[],stage)=>{
            const context=ctx();
            const template=compilePreset(context,getPreset(context,config.preset),rows,opts.actor);
            if (template.skipped) el.presetInfo.textContent='本次跳过 '+template.skipped+' 个脚本块，保留其余已启用的提示词。';
            if (!stage && plan && (kind==='discuss' || kind==='plan'))
                stage=discussContext(plan);
            const lore=await readGlobalWorldbooks(host.worldbooks,opts.worldSettings,signal);
            signal.throwIfAborted();
            if (opts.key!==chatKey(ctx())) throw Error('聊天已切换，本次未发送给导演。');
            if (opts.worldSettings?.mode!=='off') el.worldReadInfo.textContent=loreSummary(lore);
            const memory=readHistory(opts,rows,signal);
            const prompt=makeMessages(kind,opts,rows,discussion,template,stage,lore.books,memory);
            if (job) job.calls++;
            const raw=await complete(context,config,prompt,template.sample,signal,buildParams);
            signal.throwIfAborted();
            if (opts.key!==chatKey(ctx())) throw Error('聊天已切换，结果未写入。');
            return parseOutput(kind,raw);
        };
    }

    function renderHistorySettings() {
        el.historyEnabled.checked=historySettings.enabled;
        el.historyLimit.value=String(historySettings.limit);
        el.historyOptions.hidden=!historySettings.enabled;
        el.historyState.textContent=historySettings.enabled?'已开启':'未开启';
        el.historyReadInfo.textContent='';
    }
    function readHistory(opts,rows,signal) {
        if (!opts.historySettings.enabled) return null;
        signal.throwIfAborted();
        const context=ctx();
        if (opts.key!==chatKey(context)) throw Error('聊天已切换，本次未读取摘要。');
        try {
            const result=readBaiBai(host.baibai,opts.historySettings,context,rows);
            signal.throwIfAborted();
            if (opts.key!==chatKey(ctx())) throw Error('聊天已切换，本次未发送给导演。');
            el.historyReadInfo.textContent=historySummary(result);
            return result;
        } catch(e) {
            if (!signal.aborted && opts.key===room) el.historyReadInfo.textContent=e.message;
            throw e;
        }
    }
    el.historyInspect.onclick=()=>work('正在本机检查柏宝书摘要',async signal=>{
        const opts=settings();
        if (!opts.historySettings.enabled) throw Error('请先开启当前聊天的摘要读取。');
        const state=await read(opts.depth);
        const result=readHistory(opts,state.messages,signal);
        return historySummary(result)+'未请求导演模型。';
    });
    el.depth.oninput=()=>{el.historyReadInfo.textContent='';};

    function loreSummary(result) {
        return '读取 '+result.books.length+' 本 · '+result.count+' 条 · '+result.chars+' 字符'
            +(result.missing.length?'；未挂载，已排除：'+result.missing.join('、'):'');
    }
    function renderWorldSettings() {
        el.worldMode.value=worldSettings.mode;
        el.worldEntries.value=worldSettings.entries;
        el.worldLimit.value=String(worldSettings.limit);
        el.worldOptions.hidden=worldSettings.mode==='off';
        el.worldList.hidden=worldSettings.mode!=='selected';
        let names=[];
        try {
            names=mountedNames(host.worldbooks);
            el.worldMountInfo.textContent=names.length?'当前全局挂载 '+names.length+' 本：'+names.join('、'):'当前没有全局挂载的世界书。';
        } catch(e) {el.worldMountInfo.textContent=e.message;}
        const selected=new Set(worldSettings.names);
        const labels=names.map(name=>{
            const label=document.createElement('label'),input=document.createElement('input'),span=document.createElement('span');
            label.className='yd-check';input.type='checkbox';input.checked=selected.has(name);
            input.disabled=Boolean(job)||!room;span.textContent=name;
            input.onchange=()=>{
                const next=new Set(worldSettings.names);
                if (input.checked) next.add(name); else next.delete(name);
                changeWorldSettings({...worldSettings,names:[...next]});
            };
            label.append(input,span);return label;
        });
        el.worldList.replaceChildren(...labels);
        const missing=worldSettings.names.filter(name=>!names.includes(name));
        el.worldMissing.textContent=worldSettings.mode==='selected'&&missing.length?'已选但当前未挂载（不会读取）：'+missing.join('、'):'';
        el.worldMissing.hidden=!el.worldMissing.textContent;
    }
    function changeReferences({world,history}) {
        const render=history?renderHistorySettings:renderWorldSettings;
        if (job || updateNeedsReload || !room || chatKey(ctx())!==room) {
            render();
            if (!room) info('请先打开要配置的角色单聊。',true);
            return;
        }
        // A generated preview or pending proposal belongs to the old references.
        // Save the change atomically; retain confirmed plans and handwritten drafts.
        const previous={worldSettings,historySettings,offer,messages,anchor};
        const draft=el.draft.value,manualOpen=el.manual.open;
        if (world) worldSettings=normalizeWorldSettings(world);
        if (history) historySettings=normalizeHistorySettings(history);
        if (offer) {
            messages=messages.map(m=>m.decision==='待确认'?{...m,decision:'已失效'}:m);
            offer=null;
        }
        invalidatePreview();
        try {remember(true);} catch(e) {
            ({worldSettings,historySettings,offer,messages,anchor}=previous);
            el.draft.value=draft;el.manual.open=manualOpen;
            render();info(e.message,true);return;
        }
        if (el.proposal.open) el.proposal.close();
        if (previous.offer) renderThread();
        refreshPlan();
        if (world) el.worldReadInfo.textContent='';
        render();
        info(history?'当前聊天的柏宝书选项已保存。':'当前聊天的导演世界书选项已保存。');
    }
    const changeWorldSettings=world=>changeReferences({world});
    el.historyEnabled.onchange=()=>changeReferences({history:{...historySettings,enabled:el.historyEnabled.checked}});
    el.historyLimit.onchange=()=>changeReferences({history:{...historySettings,limit:Number(el.historyLimit.value)}});
    el.worldMode.onchange=()=>changeWorldSettings({...worldSettings,mode:el.worldMode.value});
    el.worldEntries.onchange=()=>changeWorldSettings({...worldSettings,entries:el.worldEntries.value});
    el.worldLimit.onchange=()=>changeWorldSettings({...worldSettings,limit:Number(el.worldLimit.value)});
    el.worldRefresh.onclick=()=>{if(!job)renderWorldSettings();};
    el.worldDetails.ontoggle=()=>{if(el.worldDetails.open && !job)renderWorldSettings();};
    el.worldInspect.onclick=()=>work('读取世界书统计（不请求模型）',async signal=>{
        try {
            const result=await readGlobalWorldbooks(host.worldbooks,worldSettings,signal);
            signal.throwIfAborted();
            el.worldReadInfo.textContent=loreSummary(result);
            return loreSummary(result)+'；未请求导演模型。';
        } catch(e) {
            if (!signal.aborted) el.worldReadInfo.textContent=e.message;
            throw e;
        }
    });

    el.mode.onchange=el.preset.onchange=showOptions;
    el.url.oninput=()=>{
        const next=address();
        if (next===service) return;
        if (service) el.key.value='';
        service=next; showModels([], ''); refreshKey();
    };
    el.models.onchange=()=>{
        const id=el.models.value;
        el.model.hidden=Boolean(id);
        el.models.title=id || '手动填写模型 ID';
        if (id) el.model.value=id;
        else { el.model.focus(); el.model.select(); }
    };
    el.forget.onclick=()=>work('本机密钥',async()=>{
        const endpoint=address();
        if (!endpoint || !savedHosts.has(endpoint)) throw Error('此地址没有已保存的密钥。');
        if (Date.now()>forgetUntil) {
            forgetUntil=Date.now()+5000;
            return '5 秒内再点一次“忘记密钥”，仅移除此地址的导演密钥。';
        }
        await forgetKey(endpoint);
        savedHosts.delete(endpoint);
        save('remember',{endpoints:[...savedHosts]},true);
        el.key.value='';refreshKey();
        return '已忘记此地址的密钥。';
    },{needsChat:false});
    el.save.onclick=()=>work('正在保存导演连接',async()=>{
        await persistConnection();
        editor.persist();
        tab('talk');
        return el.mode.value==='custom'&&savedHosts.has(address())?'连接已保存，下次会自动使用此地址的密钥。':'导演连接已保存。';
    },{needsChat:false});

    el.fetch.onclick=()=>work('正在拉取模型',async signal=>{
        const models=await loadModels(ctx(),connection(),signal);
        signal.throwIfAborted();
        showModels(models,el.model.value.trim(),true);
        return '接口返回 '+models.length+' 个模型，已显示全部可选 ID。';
    },{needsChat:false});
    el.test.onclick=()=>work('测试导演连接',async signal=>{
        await complete(ctx(),connection(),[{role:'user',content:'请只回复 OK。'}],{},signal,buildParams);
        return '导演模型已返回文本，连接正常。';
    },{needsChat:false});

    el.loadedVersion.textContent=updater?.version?'v'+updater.version:'未知';
    function updateInfo(text,error=false) {
        el.updateInfo.textContent=text;
        el.updateInfo.dataset.error=String(error);
    }
    function showUpdateState(data={}) {
        const display=versionDisplay({loaded:updater?.version,...data});
        el.updateVersion.textContent=display.text;
        el.updateVersion.dataset.state=display.state;
    }
    el.checkUpdate.onclick=()=>work('正在检查插件更新',async signal=>{
        if (!updater) throw Error('此环境不支持插件内更新。');
        showUpdateState();
        el.updateVersion.textContent='检查中…';
        updateInfo('正在检查远端提交与版本号…');
        try {
            const result=await updater.check(signal);
            signal.throwIfAborted();
            const installed=result.installedVersion,remote=result.remoteVersion;
            updateNeedsReload=Boolean(installed && installed!==updater.version);
            showUpdateState({installed,remote,upToDate:result.isUpToDate});
            el.reloadUpdate.hidden=!updateNeedsReload;
            const loaded='当前运行 v'+updater.version;
            const local='本地：'+(installed?'v'+installed+' · ':'')+(result.currentBranchName||'未知分支')+' @ '+result.currentCommitHash.slice(0,7);
            const label=updateNeedsReload?'已安装 v'+installed+'，请刷新页面生效'
                :result.isUpToDate?'本地提交已是最新'+(installed?'，无需更新':'；未能读取本地版本号')
                :remote?'发现更新：v'+updater.version+' → v'+remote:'发现远端新提交（暂无法读取版本号）';
            updateInfo(label+'\n'+loaded+'\n'+local+(result.isUpToDate?'':'\n远端：'+(remote?'v'+remote:'版本号未知')+'；点击「直接拉取更新」。')+'\n来源：'+result.remoteUrl);
            return label;
        } catch(e) {
            showUpdateState();
            el.updateVersion.textContent=signal.aborted?'未检查':'检查失败';
            updateInfo(signal.aborted?'已取消检查。':e.message,!signal.aborted);
            throw e;
        }
    },{needsChat:false});
    el.pullUpdate.onclick=()=>work('正在拉取插件更新',async()=>{
        if (!updater) throw Error('此环境不支持插件内更新。');
        if (host.busy()) throw Error('请先等待主聊天生成结束，再更新插件。');
        remember(true);
        el.updateVersion.dataset.state='idle';
        el.updateVersion.textContent='拉取中…';
        updateInfo('TT 正在拉取已配置的 Git 分支，请勿退出应用。');
        try {
            const result=await updater.pull();
            const installed=result.installedVersion;
            const commit=result.shortCommitHash?' · '+result.shortCommitHash:'';
            updateNeedsReload=!result.isUpToDate||Boolean(installed&&installed!==updater.version);
            showUpdateState({installed,downloaded:updateNeedsReload,upToDate:result.isUpToDate});
            el.reloadUpdate.hidden=false;
            const label=updateNeedsReload?'已安装'+(installed?' v'+installed:'新提交（版本号未知）')+commit+'，请刷新页面生效'
                :'本地提交已是最新'+commit+'，无需再次拉取。';
            updateInfo(label+'\n当前运行 v'+updater.version+(updateNeedsReload?'；刷新后加载新版本。已保存的计划不会被清除。':''));
            return label;
        } catch(e) {
            showUpdateState();
            el.updateVersion.textContent='拉取失败';
            updateInfo(e.message+'\n请核对网络与安装来源。未自动重试。',true);
            throw e;
        }
    },{needsChat:false,nonCancelable:true});
    el.reloadUpdate.onclick=()=>{
        if (job) return;
        if (host.busy() || host.attached() || host.input()?.value || document.querySelector('.mes_edit_textarea, dialog[open]')) {
            updateInfo('请先完成生成、编辑或处理主输入框草稿和附件，再刷新。',true);
            return;
        }
        try {remember(true);globalThis.location.reload();}
        catch(e) {updateInfo(e.message,true);}
    };

    function decision(label) {
        const msg=messages.findLast(m=>m.role==='assistant' && m.decision==='待确认');
        if (msg) msg.decision=label;
    }
    function dropOffer(label='已失效') {
        if (offer) {
            decision(label);
            offer=null;
            if (el.proposal.open) el.proposal.close();
            renderThread();
        }
    }
    for (const name of fields) el[name].oninput=()=>{
        if (name==='rounds') {
            const value=Number(el.rounds.value);
            agreedRounds=Number.isInteger(value) && value>0 && value<=50 ? value : null;
        }
        if (!['note','draft'].includes(name)) dropOffer();
        if (name==='draft') anchor='';
        else if (name!=='note') invalidatePreview();
        if (name!=='note') refreshPlan();
        remember();
    };
    el.clear.onclick=()=>{
        if (Date.now()>clearUntil) {
            clearUntil=Date.now()+5000;
            info('5 秒内再点一次可清空本聊天的导演讨论。不会删除主聊天或方向。');
            return;
        }
        messages=[];offer=null;clearUntil=0;renderThread();refreshPlan();remember();info('本聊天的导演讨论已清空。');
    };
    function adopt(text) {
        dropOffer();
        el.direction.value=text;
        el.outline.open=true;
        invalidatePreview();refreshPlan();
        remember();tab('run');
        info(el.draft.value.trim()?'大纲已更新。已有实发稿，请核对或重新预览。':'大纲已填入。确认总轮数后，可生成逐轮计划。');
    }
    el.use.onclick=()=>{
        const last=messages.findLast(m=>m.role==='assistant');
        if (last) adopt(last.text); else info('请先和导演聊聊。');
    };
    async function ensureUnchanged(before,depth,signal) {
        signal.throwIfAborted();
        const after=await read(depth);
        signal.throwIfAborted();
        if (after.busy || previewKey(before)!==previewKey(after) ||
            JSON.stringify(before.messages)!==JSON.stringify(after.messages))
            throw Error('讨论或编排期间正文有变化，请重新确认。');
    }

    async function buildPlan(prior,opts,cfg,before,signal,seed=null) {
        if (prior?.pending) throw Error('请先人工处理待确认轮次，再重新编排。');
        if (before.busy || before.last==='user') throw Error('请先等角色回完，再生成计划。');
        const writer=makeWriter(cfg,opts);
        return arrange(prior,opts,cfg.tokens,async stage=>{
            status('第 '+(job.calls+1)+' 次请求 · 编排 '+stage.起始轮+'–'+stage.结束轮+' / '+opts.rounds+' 轮',
                stage.起始轮-1,opts.rounds);
            const steps=await writer('schedule',before.messages,signal,[],stage);
            await ensureUnchanged(before,opts.depth,signal);
            return steps;
        },signal,seed);
    }

    function showReview() {
        if (!job && offer) showOffer(el,offer,spec(),plan);
    }
    el.review.onclick=showReview;
    el.later.onclick=()=>{
        el.proposal.close();
        tab('talk');
        info('暂不应用。可直接告诉导演要改哪里，也能重新打开待定方案。');
        el.note.focus();
    };
    el.proposal.oncancel=e=>{e.preventDefault();el.later.click();};
    el.reject.onclick=()=>{
        dropOffer('未采用');
        remember();refreshPlan();tab('talk');
        info('已放弃这份提议，原设定和计划不变。');
        el.note.focus();
    };
    el.accept.onclick=async()=>{
        const item=offer;
        if (!item || job || el.accept.disabled) return;
        el.accept.disabled=true;
        try {
            const current=await read(1);
            if (offer!==item || current.key!==room) return;
            if (current.busy || previewKey(current)!==item.anchor) {
                dropOffer();refreshPlan();remember();
                info('主聊天已变化，未采用旧提议。请让导演按最新正文重排。',true);
                return;
            }
            const previous={plan,offer,anchor,agreedRounds,messages};
            const values=Object.fromEntries(fields.map(name=>[name,el[name].value]));
            const next=item.spec;
            el.actor.value=next.actor;el.direction.value=next.direction;el.requirements.value=next.requirements;
            agreedRounds=next.rounds;
            if (agreedRounds) el.rounds.value=String(agreedRounds);
            if (item.plan) plan=item.plan;
            invalidatePreview();
            offer=null;
            messages=messages.map(m=>m.decision==='待确认'?{...m,decision:'已采用'}:m);
            try {remember(true);} catch(e) {
                ({plan,offer,anchor,agreedRounds,messages}=previous);
                for (const name of fields) el[name].value=values[name];
                throw e;
            }
            el.proposal.close();
            el.outline.open=!item.plan;
            resetUntil=0;renderThread();drawPlan();tab('talk');
            info(item.plan?'计划已采用，尚未发送。可继续聊，或到「编排与代写」开始。':'设定已采用。可以继续聊，或说“按这个排好每轮候选”。');
            el.note.focus();
        } catch(e) {
            el.proposal.close();
            info(e.message,true);
        } finally {el.accept.disabled=false;}
    };
    function converse(extract=false) {
        return work(extract?'整理已讨论的大纲':'导演正在回复 · 第 1 次请求',async (signal,current)=>{
            const note=el.note.value.trim();
            if (extract && !messages.some(m=>m.role==='assistant')) throw Error('请先和导演交流，再提炼大纲。');
            if (!extract && !note) throw Error('先写下想和导演商量的事。');
            const config=connection();
            const state=await read(config.depth);
            signal.throwIfAborted();
            if (state.busy) throw Error('请等当前回复完成再讨论。');
            if (offer && offer.anchor!==previewKey(state)) {
                dropOffer();remember();refreshPlan();
            }
            const oldMessages=messages;
            const oldOffer=offer;
            const thread=extract?messages:[...messages,{role:'user',text:note}];
            if (!extract) {el.note.value='';messages=thread;renderThread();}
            const prior=plan && plan.done<plan.steps.length?plan:null;
            try {
                const options={...settings(),agreedRounds,batch:batchSize(config.tokens),
                    startRound:(prior?.done??0)+1,proposal:pendingContext(offer)};
                const answer=await makeWriter(config,options)(extract?'plan':'discuss',state.messages,signal,thread);
                signal.throwIfAborted();
                if (answer.action!=='chat') await ensureUnchanged(state,config.depth,signal);
                const proposed=await propose(answer,spec(),plan,offer,(next,seed)=>
                    buildPlan(prior,{...options,...next},config,state,signal,seed));
                signal.throwIfAborted();
                if (room!==state.key || messages!==thread) throw Error('讨论已变化，本次结果未保存。');
                const text=answer.reply || (proposed?.plan?'已整理好候选，请看这份计划。':proposed?'整理好了，请核对这份设定。':'当前方案没有变化。');
                const entry={role:'assistant',text};
                if (proposed) {
                    offer={...proposed,anchor:previewKey(state),calls:current.calls};
                    entry.decision='待确认';
                }
                const previous=proposed?thread.map(m=>m.decision==='待确认'?{...m,decision:'已替换'}:m):thread;
                messages=[...previous,entry].slice(-80);
                remember(true);
                renderThread();
                current.review=Boolean(proposed);
                return (proposed?'方案待确认':answer.plain?'仅收到文字回复，计划未改':'导演已回复')+' · 模型请求 '+current.calls+' 次';
            } catch(e) {
                if (room===state.key && (!signal.aborted || messages===thread)) {
                    messages=oldMessages;offer=oldOffer;
                    if (!extract) el.note.value=note;
                    renderThread();remember();
                }
                throw Error((e?.message||'本次操作未完成。')+(current.calls?'（已请求 '+current.calls+' 次）':''));
            }
        });
    }
    el.ask.onclick=()=>converse();
    el.note.onkeydown=e=>{
        if (e.key==='Enter' && !e.shiftKey && !e.isComposing && !job) {
            e.preventDefault(); el.ask.click();
        }
    };
    el.plan.onclick=()=>converse(true);

    function recover(mode) {
        if (chatKey(ctx())!==room) {roomChanged();info('聊天已切换，请确认当前计划。',true);return;}
        return work('处理待确认轮次',async signal=>{
            const prior=plan,key=room;
            if (!prior?.pending) throw Error('没有待人工确认的轮次。');
            if (host.busy()) throw Error('酒馆正在生成，请等回复结束后再确认。');
            // A transcript read is optional enrichment, not a condition for manual confirmation.
            let state=null;
            if (mode==='complete') {
                try {state=await read(12);} catch {}
            }
            signal.throwIfAborted();
            if (room!==key || chatKey(ctx())!==key || plan!==prior)
                throw Error('聊天或计划已切换，本次未修改。');
            if (state?.busy || host.busy()) throw Error('酒馆正在生成，请等回复结束后再确认。');
            const round=prior.done+1;
            let next=resolvePending(prior,mode==='complete'?'complete':'retry',state?.messages??[]);
            if (mode==='skip') next=deleteRound(next,next.done);
            applyPlanChange(next.steps.length?next:null,{updateRounds:mode==='skip',resetDraft:true});
            if (mode==='complete') return '已人工确认第 '+round+' 轮完成。未发送新消息，可继续剩余轮次。';
            if (mode==='skip') return '已跳过第 '+round+' 轮并删除候选。主聊天不变，未发送新消息。';
            return '已解除待确认状态，保留第 '+round+' 轮。请检查主聊天后手动续跑或编辑候选。';
        });
    }
    el.reconcile.onclick=()=>recover('complete');
    el.retryPending.onclick=()=>recover('retry');
    el.skipPending.onclick=()=>recover('skip');
    el.resetPlan.onclick=()=>{
        if (!plan || job) return;
        if (Date.now()>resetUntil) {
            resetUntil=Date.now()+5000;
            info('5 秒内再点一次会清除本段的计划和进度。保留大纲、要求和主聊天。');
            return;
        }
        dropOffer();plan=null;resetUntil=0;el.outline.open=true;
        invalidatePreview();drawPlan();remember();
        info('已清除分轮计划。可以修改大纲后重新编排。');
    };

    el.arrange.onclick=()=>work('正在读取大纲',async signal=>{
        const opts={...settings(),rounds:number(el.rounds,1,50,'总轮数')};
        const cfg=connection(), before=await read(opts.depth);
        const next=await buildPlan(plan,opts,cfg,before,signal);
        signal.throwIfAborted();
        const old=plan;
        plan=next;
        try { remember(true); } catch(e) { plan=old; throw e; }
        dropOffer();agreedRounds=opts.rounds;
        resetUntil=0; invalidatePreview();remember();
        el.outline.open=false;
        drawPlan();
        return '已编排 '+(next.steps.length-next.done)+' 轮，尚未发送。展开下方各轮可修改。';
    });

    function player(options) {
        const writer=makeWriter(connection(),options);
        return {
            read, between:delay,
            write:(rows,signal,index)=>writer('compose',rows,signal,[],options.plan
                ? turnContext(options.plan,options.offset+index)
                : {本轮:index+1,总轮数:options.rounds}),
            send:(text,at)=>command({action:'send',at,text}),
        };
    }
    function runOptions() {
        const opts={...settings(),rounds:number(el.rounds,1,50,'轮数')};
        if (plan) checkPlan(plan,opts);
        return {...opts,plan,offset:plan?.done??0};
    }
    el.preview.onclick=()=>work('导演正在代写',async signal=>{
        const opts=runOptions();
        const draft=await nextLine(player(opts),opts,signal);
        signal.throwIfAborted();
        el.draft.value=draft.text;el.manual.open=true;
        anchor=draft.anchor; remember();refreshPlan();
        return '已生成预览，没有发到主聊天。可以修改或重新生成。';
    });
    function start(once) {
        return work('准备读取正文',async (signal,current)=>{
            if (offer) throw Error('有一份待定方案，请先回到「商量剧情」选择采用或不采用。');
            const base=runOptions();
            const rounds=once?1:base.rounds-base.offset;
            const opts={...base,rounds,draft:el.draft.value,anchor};
            const total=base.plan?base.rounds:rounds;
            current.done=base.offset;
            remember(true);
            await play(player(opts),opts,signal,({phase,done:relative,line,reply,count})=>{
                const done=relative+base.offset;
                current.done=done;
                if (room!==opts.key || plan!==base.plan) return;
                const mark=(done+1)+'/'+total;
                if (phase==='writing') status((plan?'临场改写 · ':'代写中 · ')+mark,done,total);
                if (phase==='sending') {
                    if (plan) {
                        plan.pending={line,count};
                        try {remember(true);} catch (e) { delete plan.pending;throw e; }
                    }
                    current.inChat=true;
                    status('等回复 · '+mark,done,total);
                }

                if (phase==='posted') {
                    if (relative===0) {el.draft.value=''; anchor='';el.manual.open=false;remember();}
                    el.recent.textContent='本轮已发 · '+line;
                    el.recent.hidden=false;
                }
                if (phase==='received') {
                    current.inChat=false;
                    if (plan) {
                        Object.assign(plan.steps[done-1],{sent:line,reply:excerpt(reply)});
                        plan.done=done;
                        delete plan.pending;
                        drawPlan();remember(true);
                    }
                    status('已完成 '+done+'/'+total+' 轮',done,total);
                }
            });
            return '已完成 '+current.done+'/'+total+' 轮，自动发送已结束。';
        },{running:true});
    }
    el.start.onclick=()=>start(false);
    el.once.onclick=()=>start(true);

    for (const k of ['CHAT_CHANGED','CHAT_LOADED']) {
        if (host.types[k]) host.events.on(host.types[k],()=>{
            if (job) cancel('聊天已切换或重载');
            roomChanged();
        });
    }
    host.events.on(host.types.GENERATION_STOPPED,()=>{if(job?.running)cancel('收到酒馆停止指令');});
    const initial=load('connection',{mode:'custom',preset:'none',depth:6,tokens:4096,defaults:false});
    options(initial.mode,initial.preset);
    el.url.value=initial.url||''; el.model.value=initial.model||'';
    service=address(); refreshKey();
    showModels(Array.isArray(initial.models)?initial.models:[],el.model.value);
    el.tokens.value=initial.tokens; el.depth.value=initial.depth;
    el.defaults.checked=Boolean(initial.defaults);
    roomChanged();
    tab(initial.mode==='custom' && !initial.model ? 'setup':'talk');
    return ui;
}

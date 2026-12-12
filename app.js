import { mountPanel } from './panel.js';
import { createController } from './controller.js';
import { inventory, compilePreset, getPreset } from './preset.js';
import { loadModels, complete, baseUrl } from './api.js';
import { putKey, forgetKey } from './vault.js';
import { makeMessages, parseOutput } from './prompt.js';
import { arrange, checkPlan, excerpt, outlineContext, signature, turnContext } from './outline.js';
import { presetEditor, renderSteps } from './views.js';
import { chatKey, createReader, play, nextLine, previewKey } from './run.js';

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

export function boot(host, buildParams) {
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
    let plan=null, resetUntil=0;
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
        save(room,{messages:messages.slice(-80), anchor,plan,
            ...Object.fromEntries(fields.map(name=>[name,el[name].value]))},strict);
    }
    function refreshPlan() {
        el.boardBar.hidden=!plan;
        el.reconcile.hidden=!plan?.pending || Boolean(job?.inChat);
        el.manualLabel.textContent=el.draft.value.trim()?'下一条实发稿 · 按原文发送':'手写下一条（可选）';
        const finished=plan && plan.done===plan.steps.length;
        const changed=plan && plan.signature!==signature({...settings(false),rounds:Number(el.rounds.value)});
        el.progress.textContent=plan?'已完成 '+plan.done+' / '+plan.steps.length+' 轮':'';
        el.arrange.textContent=!plan?'生成逐轮计划':plan.done?'重排剩余轮次':'重新编排';
        el.arrangeInfo.textContent=plan?'保留已完成记录，替换未发候选。':'先排每轮目标和候选，不发送。';
        el.notice.textContent=plan?.pending ? '请查看主聊天。确认上轮已完整回复后点下方核对；如未发出，可重新编排。'
            :changed?'设定已变，请按新要求重排。'
            :finished?'本段已完成。可增加总轮数继续编排，或清除计划开始新一段。'
            :plan && el.draft.value.trim()?'下一轮将直接使用实发稿；清空后恢复临场改写。':'';
        el.notice.hidden=!el.notice.textContent;
        el.start.textContent=plan?'按计划连跑':'直接连跑';
        if (plan && plan.done && !finished) el.start.textContent='续跑 '+(plan.steps.length-plan.done)+' 轮';
        el.runInfo.textContent=plan?'每轮根据大纲、候选和最新回复调整实发内容。暂停后可修改未发轮次。'
            :'未分轮时直接按大纲代写。每轮发一条，等角色回完再继续。';
    }
    function drawPlan() {
        refreshPlan();
        renderSteps(el.board,plan,()=>{invalidatePreview();remember();refreshPlan();},Boolean(job));
    }
    function invalidatePreview() {
        if (anchor) {el.draft.value='';anchor='';el.manual.open=false;}
    }
    function renderThread() {
        const content=document.createDocumentFragment();
        if (!messages.length) {
            const empty=document.createElement('div');
            empty.className='yd-empty';
            empty.textContent='先聊聊这段故事。你可以让导演读当前正文，讨论人物想法，再把商量好的方向交给它。';
            content.append(empty);
        }
        for (const turn of messages) {
            const entry=document.createElement('div'), who=document.createElement('strong');
            entry.className='yd-entry'; entry.dataset.side=turn.role;
            who.textContent=turn.role==='user'?'你':'导演';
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
        plan=Array.isArray(data.plan?.steps) ? data.plan : null;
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
        if (!job) options(el.mode.value,el.preset.value);
        root.hidden=false; mini.hidden=true;
        el.thread.scrollTop=el.thread.scrollHeight;
    }
    ui.menu.onclick=ui.settings.onclick=el.show.onclick=open;

    function cancel(reason='已暂停') {
        if (!job) return;
        job.reason=reason;
        job.aborter.abort();
        el.stop.disabled=el.pause.disabled=true;
        info(job.inChat ? '暂停已生效，已发出的这轮等待酒馆回完，不再发下一条。' : reason+'，不会继续发送。');
        el.show.textContent='正在暂停';
    }
    function lock(value) {
        root.querySelectorAll('[data-work],input,select,textarea').forEach(node=>node.disabled=value);
        el.stop.disabled=el.pause.disabled=false;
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

    async function work(label,fn,{needsChat=true,running=false}={}) {
        if (job) return;
        roomChanged();
        if (needsChat && !room) { info('请先打开目标单聊。',true);return; }
        const aborter=new AbortController();
        const current=job={aborter,room,done:0,inChat:false,running};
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
            job=null; lock(false);refreshPlan();
            if (root.hidden && current.room===room && !aborter.signal.aborted)
                globalThis.toastr?.[isError?'warning':'info']?.(title,'故事导演',{escapeHtml:true});
        }
    }

    function settings(validate=true) {
        return {key:room,actor:el.actor.value.trim() || ctx().name1 || '梅洛',
            direction:el.direction.value.trim(),requirements:el.requirements.value.trim(),rules:editor.current(),
            depth:validate?number(el.depth,1,12,'上下文条数'):Number(el.depth.value)};
    }
    function makeWriter(config, opts) {
        return async (kind,rows,signal,discussion=[],stage)=>{
            const context=ctx();
            const template=compilePreset(context,getPreset(context,config.preset),rows,opts.actor);
            if (template.skipped) el.presetInfo.textContent='本次跳过 '+template.skipped+' 个脚本块，保留其余已启用的提示词。';
            if (!stage && plan && (kind==='discuss' || kind==='plan'))
                stage=outlineContext(plan.steps,plan.done,plan.steps.length);
            const prompt=makeMessages(kind,opts,rows,discussion,template,stage);
            const raw=await complete(context,config,prompt,template.sample,signal,buildParams);
            signal.throwIfAborted();
            if (opts.key!==chatKey(ctx())) throw Error('聊天已切换，结果未写入。');
            return parseOutput(kind,raw);
        };
    }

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

    for (const name of fields) el[name].oninput=()=>{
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
        messages=[];clearUntil=0;renderThread();remember();info('本聊天的导演讨论已清空。');
    };
    function adopt(text) {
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
    el.ask.onclick=()=>work('导演正在读正文、回复你', async signal=>{
        const note=el.note.value.trim();
        if (!note) throw Error('先写下想跟导演商量的事。');
        const config=connection();
        const state=await read(config.depth);
        if (state.busy) throw Error('请等当前回复完成再讨论。');
        const line={role:'user',text:note};
        const thread=[...messages,line];
        el.note.value='';
        messages=thread;
        renderThread(); remember();
        try {
            const text=await makeWriter(config,settings())('discuss',state.messages,signal,thread);
            signal.throwIfAborted();
            messages=[...thread,{role:'assistant',text}].slice(-80);
            renderThread(); remember();
            return '导演已回复。可继续商量，或提炼为大纲。';
        } catch (e) {
            if (room===state.key && messages===thread) {
                messages=thread.slice(0,-1); el.note.value=note; renderThread(); remember();
            }
            throw e;
        }
    });
    el.note.onkeydown=e=>{
        if (e.key==='Enter' && !e.shiftKey && !e.isComposing && !job) {
            e.preventDefault(); el.ask.click();
        }
    };
    el.plan.onclick=()=>work('正在整理讨论',async signal=>{
        if (!messages.some(m=>m.role==='assistant')) throw Error('请先和导演交流，再提炼大纲。');
        const config=connection(), state=await read(config.depth);
        const plan=await makeWriter(config,settings())('plan',state.messages,signal,messages);
        signal.throwIfAborted();
        adopt(plan);
    });

    el.reconcile.onclick=()=>work('核对上次玩家消息和回复',async signal=>{
        const pending=plan?.pending;
        if (!pending) throw Error('没有待核对的轮次。');
        const state=await read(2);
        signal.throwIfAborted();
        const [sent,reply]=state.messages;
        if (state.busy || state.last!=='assistant' || state.count!==pending.count+2 ||
            sent?.floor!==pending.count || sent.role!=='user' || sent.text.trim()!==pending.line ||
            !reply?.text || reply.role!=='assistant' || /^\s*\[?(?:API\s*(?:错误|error)|请求失败|生成失败|error:)/i.test(reply.text))
            throw Error('未匹配到上轮消息和完整回复，进度未变。请检查主聊天。');
        Object.assign(plan.steps[plan.done],{sent:pending.line,reply:excerpt(reply.text)});
        ++plan.done;
        delete plan.pending;
        el.draft.value='';anchor='';el.manual.open=false;
        drawPlan();remember(true);
        return '已核对第 '+plan.done+' 轮。没有发送新消息。';
    });
    el.resetPlan.onclick=()=>{
        if (!plan || job) return;
        if (Date.now()>resetUntil) {
            resetUntil=Date.now()+5000;
            info('5 秒内再点一次会清除本段的计划和进度。保留大纲、要求和主聊天。');
            return;
        }
        plan=null;resetUntil=0;el.outline.open=true;
        invalidatePreview();drawPlan();remember();
        info('已清除分轮计划。可以修改大纲后重新编排。');
    };

    el.arrange.onclick=()=>work('正在读取大纲',async signal=>{
        const opts={...settings(),rounds:number(el.rounds,1,50,'总轮数')};
        const cfg=connection(), writer=makeWriter(cfg,opts);
        const before=await read(opts.depth);
        if (before.busy || before.last==='user') throw Error('请先等角色回完，再生成计划。');
        const check=async()=>{
            signal.throwIfAborted();
            const after=await read(opts.depth);
            if (after.busy || previewKey(before)!==previewKey(after) ||
                JSON.stringify(before.messages)!==JSON.stringify(after.messages))
                throw Error('编排期间正文有变化，请重新编排。');
            signal.throwIfAborted();
        };
        const next=await arrange(plan,opts,cfg.tokens,async stage=>{
            status('编排第 '+stage.起始轮+'–'+stage.结束轮+' 轮 · 共 '+opts.rounds+' 轮',stage.起始轮-1,opts.rounds);
            const steps=await writer('schedule',before.messages,signal,[],stage);
            await check();
            return steps;
        },signal);
        signal.throwIfAborted();
        const old=plan;
        plan=next;
        try { remember(true); } catch(e) { plan=old; throw e; }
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

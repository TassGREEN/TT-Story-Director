import { checkedTool, FIX_TOOL, CHECK_TOOL } from './catalog.js';
import { BRIDGE_TOOLS, BridgeFault, checkBridgeTool, permits, captureSetter } from './bridge/contract.js';
import { changeSetting, readSettings } from './bridge/plugin-settings.js';
import { logDetails, nativeCall, runScript } from './bridge/probes.js';
import { createJobs, readChat, sendChat, testGeneration } from './bridge/chat.js';
import { directorStatus } from './director-dock.js';
import { DiagnosticError, inspectPlugin, listPlugins } from './diagnostics-plugins.js';
import { logs, memory, requests, status } from './diagnostics-summaries.js';

const ttEvents = [
    'APP_READY','EXTENSIONS_FIRST_LOAD','CHAT_CHANGED','CHAT_LOADED','SETTINGS_UPDATED',
    'GENERATION_STARTED','GENERATION_STOPPED','GENERATION_ENDED',
    'MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_EDITED','MESSAGE_SWIPED','MESSAGE_DELETED',
    'PRESET_CHANGED','CONNECTION_PROFILE_LOADED','WORLD_INFO_ACTIVATED','TOOL_CALLS_PERFORMED',
];
const knownEvents = new Set([...ttEvents,...BRIDGE_TOOLS.map(t=>t.name),FIX_TOOL,CHECK_TOOL,'bridge_read','bridge_debug','bridge_full',
    'bridge_connected','bridge_disconnected','workbench_ready','session_started','session_ended']);
const sources = ['ui','agent','codex','tt','system'];
const states = ['ok','error','start','cancelled'];
const cancellation = () => new DiagnosticError('已取消操作。');

export function createDiagnostics({api,extensions,context,busy,approve,onEvent,host,getMode=()=>'read',getRememberedMode=getMode,
    getTools,connections,sessionMemory,corrections,restartReady,loadWorld=()=>import('/scripts/world-info.js'),loadPower=()=>import('/scripts/power-user.js')}) {
    const events = [], listeners = [];
    let disposed = false, reloadRequired = false, pending = null, saved = 0;
    const jobs=createJobs(record);
    const isWorking=()=>Boolean(pending || jobs.busy());
    const blocksWrite=()=>busy() || jobs.busy() || directorStatus().busy || corrections?.busy;
    let revision=0;
    function record(name,source='system',status='ok') {
        if (disposed || !knownEvents.has(name) || !sources.includes(source) || !states.includes(status)) return;
        const item = Object.freeze({at:Date.now(),source,name,status});
        events.unshift(item);
        if (events.length>100) events.pop();
        try {onEvent?.(item);} catch { /* Reporting cannot undo an action. */ }
    }
    // Keep the event bus, never the initial chat/character context.
    const {eventSource:bus,eventTypes} = context?.() || {};
    for (const name of ttEvents) {
        const event = eventTypes?.[name];
        if (!event || !bus?.on) continue;
        const listener = ()=>{
            if (name==='SETTINGS_UPDATED') saved++;
            if (name.startsWith('MESSAGE_') || name.startsWith('CHAT_') || name==='PRESET_CHANGED' ||
                name==='CONNECTION_PROFILE_LOADED') revision++;
            record(name,'tt');
        };
        bus.on(event,listener);
        listeners.push([event,listener]);
    }
    function dispose() {
        disposed = true;
        pending?.abort();
        for (const [event,listener] of listeners) {
            (bus.removeListener || bus.off)?.call(bus,event,listener);
        }
        listeners.length = 0;
        events.length = 0;
    }

    // One pending approval across the in-app panel, Agent and bridge. Only the
    // receiving window can grant access; a request cannot supply its own mode.
    async function review(tool,args,meta,prompt,commit) {
        const {source,signal,runId}=meta;
        const external=source==='codex';
        const write=tool.write && (tool.name!=='tt_native' || args.method===captureSetter);
        const bound=tool.workspace || ['tt_chat_read','tt_chat_send','tt_test_generation'].includes(tool.name);
        const blocked=()=>blocksWrite() || (tool.workspace && (host?.isChatSaving || host?.canSubmitAgentGuidance?.('x')));
        const initial=revision;
        const fail=(code,message)=>{throw external?new BridgeFault(code):new DiagnosticError(message);};
        if (disposed || signal?.aborted) throw cancellation();
        if (pending) fail('busy','已有操作正在确认或执行。');
        if (write && blocked()) fail('busy','主聊天、导演或调试任务正在运行，请稍后再操作。');
        if (!approve || (external && typeof meta.beforeCommit!=='function')) fail('denied','无法请求确认，未执行操作。');
        const controller = pending = new AbortController();
        const cancel = ()=>controller.abort();
        signal?.addEventListener('abort',cancel,{once:true});
        const timer = setTimeout(cancel,external?40000:45000);
        function checkState() {
            if(disposed || controller.signal.aborted || signal?.aborted) fail('denied','确认已取消或超时，未执行操作。');
            if(external) checkBridgeTool(tool.name,args,getMode());
            if((write && blocked()) || (bound && initial!==revision))
                fail('stale','确认期间目标或生成状态已变化，未执行操作。');
        }
        async function check() {
            checkState();
            if(external) await meta.beforeCommit();
            checkState();
        }
        try {
            const aborted = new Promise(resolve=>controller.signal.addEventListener('abort',()=>resolve(false),{once:true}));
            const accepted = await Promise.race([aborted,approve({
                ...prompt,signal:controller.signal,source,runId,write,
            })]);
            clearTimeout(timer);
            if (accepted!==true) fail('denied','确认已取消或超时，未执行操作。');
            await check();
            checkState();
            return await commit(check);
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort',cancel);
            controller.abort();
            pending=null;
        }
    }

    async function toggle({id,enabled},confirm) {
        const before = inspectPlugin(extensions,id);
        if (!before.canToggle) throw new DiagnosticError('不允许切换工作台自身、系统插件或来源不明的插件。');
        if (before.enabled===enabled) return {id,enabled,changed:false,reloadRequired};
        const label = enabled?'启用':'停用';
        return confirm({
            title:label+'「'+before.name+'」？',
            detail:'插件 ID：'+id+'。将更改 TT 的扩展开关，部分钩子可能立即生效。不会自动刷新。',
            confirmLabel:'确认'+label,
        },async()=>{
            const current = inspectPlugin(extensions,id);
            if (busy() || !current.canToggle || current.enabled!==before.enabled || current.version!==before.version ||
                current.name!==before.name || current.scope!==before.scope)
                throw new DiagnosticError('确认期间插件或生成状态已变化，未执行操作。请刷新清单。');
            // Once TT starts writing, cancellation cannot undo the effect. Never
            // retry an ambiguous result; re-read settings even on the success path.
            const savedBefore = saved;
            try {
                if (enabled) await extensions.enableExtension(id,false);
                else await extensions.disableExtension(id,false);
                reloadRequired = true;
                // TT 2.4 discards saveSettings()'s boolean, even on failure. Check
                // for the host's post-save event in addition to reading memory.
                const missingSave = bus?.on && eventTypes?.SETTINGS_UPDATED && saved===savedBefore;
                if (inspectPlugin(extensions,id).enabled!==enabled || missingSave)
                    throw new DiagnosticError('插件开关状态未通过复核。');
            } catch {
                throw new DiagnosticError('插件开关修改结果无法确认，请在 TT 复核状态。没有自动重试。');
            }
            return {id,enabled,changed:true,reloadRequired};
        });
    }

    async function execute(name,args={},meta={}) {
        const {source,signal,target} = meta;
        if (!['ui','agent','codex'].includes(source)) throw new DiagnosticError('调用来源无效。');
        const external=source==='codex';
        const session=source==='agent' && target?.kind==='session';
        const tool=external?checkBridgeTool(name,args,getMode()):
            checkedTool(name,args,source==='ui' || session,session);
        // Schemas permit scalar arguments only. Pin the exact approved values.
        args=Object.freeze({...args});
        if (disposed || signal?.aborted) throw cancellation();
        if (name==='tt_events') return {events:events.slice()};
        const confirm=(prompt,commit)=>review(tool,args,meta,prompt,commit);
        const controls={api,host,extensions,context,jobs,review:confirm,source,getTools,loadWorld,loadPower,
            connections,restartReady:external?restartReady:null,memoryCapabilities:external?sessionMemory?.capabilities:null,
            storyAccess:external?corrections?.access:null,
            signal:signal??new AbortController().signal,markReload:()=>{reloadRequired=true;},
            read:(op,params)=>execute(op,params,meta)};
        record(name,source,'start');
        try {
            let result;
            switch (name) {
                case 'tt_status': {
                    const bridgeMode=getMode();
                    result={...status(api,extensions,busy,reloadRequired),bridgeMode,rememberedMode:getRememberedMode(),bridgeBusy:isWorking(),
                        availableTools:BRIDGE_TOOLS.filter(t=>permits(bridgeMode,t.mode)).map(t=>t.name),
                        lastJob:jobs.snapshot()};
                    break;
                }
                case 'tt_plugins': result = listPlugins(extensions); break;
                case 'tt_inspect': result = inspectPlugin(extensions,args.id); break;
                case 'tt_logs': result = await logs(api,extensions); break;
                case 'tt_requests': result = await requests(api); break;
                case 'tt_memory': result = await memory(api,context); break;
                case 'tt_toggle_plugin': result = await toggle(args,confirm); break;
                case 'tt_plugin_settings': result=readSettings(extensions,args); break;
                case 'tt_set_plugin_setting': result=await changeSetting(controls,args); break;
                case 'tt_log_details': result=await logDetails(controls,args); break;
                case 'tt_test_generation': result=await testGeneration(controls,args); break;
                case 'tt_chat_read': result=await readChat(controls,args); break;
                case 'tt_chat_send': result=await sendChat(controls,args); break;
                case 'tt_native': result=await nativeCall(controls,args); break;
                case 'tt_run_script': result=await runScript(controls,args); break;
                case CHECK_TOOL:
                    if(!session || !corrections) throw new DiagnosticError('仅限原生助手按楼排查。');
                    result=await corrections.invokeCheck(args,meta);
                    break;
                case FIX_TOOL:
                    if(!session || !corrections) throw new DiagnosticError('仅限原生助手按楼校正。');
                    result=await corrections.invoke(args,meta);
                    break;
                default: {
                    if(tool.sessionOnly) {
                        if(!sessionMemory || !session) throw new DiagnosticError('仅限原生助手会话。');
                        result=await sessionMemory.query(name,args,meta);
                        break;
                    }
                    if(!tool.workspace) throw new DiagnosticError('工具未实现。');
                    const {runWorkspace}=await import('./workspace/index.js');
                    if(disposed || signal?.aborted) throw cancellation();
                    result=await runWorkspace(controls,tool,args);
                }
            }
            if (!tool.write && (disposed || signal?.aborted)) throw cancellation();
            if(!result?.accepted) record(name,source,'ok');
            return result;
        } catch (error) {
            const cancelled = signal?.aborted || (error instanceof DiagnosticError && error.message.includes('取消')) ||
                (error instanceof BridgeFault && ['denied','stale'].includes(error.code));
            record(name,source,cancelled?'cancelled':'error');
            if (error instanceof DiagnosticError || error instanceof BridgeFault) throw error;
            throw new DiagnosticError(tool.title+'失败，请检查 TT 接口后重试。');
        }
    }
    return {execute,dispose,record,isWorking};
}

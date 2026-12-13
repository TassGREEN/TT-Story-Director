import { editProfile, savingProfile } from './profile.js';
import { ConnectionError, connectionRoute, sendQuiet } from './connection-route.js';
import { nativeSettingsAvailable } from './native-api.js';

const unavailable='无法读取酒馆连接，请检查 TT 版本和原生助手设置。';
const stale='助手或模型目标已变化，请刷新后重新确认。';
const resync='助手连接尚未同步，请在「设置 → API 连接」重新应用模型目标。';
const changed='助手连接已变化，本次已停止。请核对模型后再继续。';
const trim=value=>typeof value==='string'?value.trim():'';
const safe=error=>error instanceof ConnectionError?error.message:unavailable;
const sameModel=(a,b)=>a?.mode===b?.mode && a?.connectionRef===b?.connectionRef && a?.modelId===b?.modelId;
const title=(name,model,source)=>[trim(name)!==trim(model)?trim(name):'',trim(model),source].filter(Boolean).join(' · ');
const isTarget=model=>trim(model?.connectionRef).startsWith('model-target-');
const configured=model=>Boolean(model?.mode==='connectionRef' && trim(model.connectionRef) && trim(model.modelId));
const sorted=(_key,value)=>value && typeof value==='object' && !Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value;

function list(helper,targets,proxies) {
    const entries=targets.map(target=>{
        const entry={label:title(target.name,target.model,trim(target.api))||'未命名目标'};
        try {
            entry.ref=helper.modelTargetConnectionRef(target);
            const model=helper.modelBindingFromTarget(target);
            const connection=helper.buildLlmConnectionFromModelTarget(target);
            const route=connectionRoute(connection,model,proxies);
            entry.label=title(target.name,model.modelId,route.fields.chat_completion_source);
            entry.model=model;
            entry.connection=connection;
            entry.key=JSON.stringify([target.id,entry.label,route.key]);
        } catch(error) {entry.issue=error instanceof ConnectionError?error.message:'该目标缺少模型或密钥引用，请在酒馆 API 设置中核对。';}
        return entry;
    });
    // TT normalizes target IDs. Two different IDs can become the same connection.
    const seen=new Map();
    for(const entry of entries) {
        if(!entry.ref) continue;
        const prior=seen.get(entry.ref);
        if(prior) entry.issue=prior.issue='模型目标 ID 冲突，请先到酒馆 API 设置中处理。';
        seen.set(entry.ref,entry);
    }
    return entries;
}

export function createConnections({api,context,busy=()=>false,
    loadTargets=()=>import('/scripts/tauritavern/agent/model-target-llm-connection.js'),
    loadOpenAI=()=>import('/scripts/openai.js')}) {
    const sessions=()=>api?.agent?.sessions;
    const canSave=()=>typeof sessions()?.profile?.save==='function' && typeof sessions()?.list==='function' &&
        typeof api?.llmConnections?.load==='function';

    // Reading the panel, diagnostics or a route never materializes a target.
    // Only the host's explicit Session profile save should do that for us.
    async function catalog(connection) {
        let helper,targets,openai;
        try {
            helper=await loadTargets();
            targets=helper.listSavedModelTargets(context());
        } catch {targets=null;}
        if(connection?.routing?.reverseProxy?.preset || targets?.some(t=>t.proxy && t.proxy!=='None')) {
            try {openai=await loadOpenAI();} catch { /* non-proxy targets remain usable */ }
        }
        // Read live settings after the final await, including after loading a
        // proxy module. Saving must not use a pre-confirmation copy of targets.
        return ()=>{
            const proxies=openai?.proxies;
            const entries=targets?list(helper,helper.listSavedModelTargets(context()),proxies):null;
            return {entries,proxies};
        };
    }
    async function snapshot(profile) {
        const model=profile?.model;
        let connection;
        if(configured(model)) {
            try {connection=(await api.llmConnections.load(model.connectionRef)).connection;}
            catch { /* deleted or no longer valid in TT */ }
        }
        const read=await catalog(connection);
        const {entries,proxies}=read();
        const target=isTarget(model)?entries?.find(item=>item.ref===model.connectionRef):null;
        const data={entries,proxies,target,stored:Boolean(connection && connection.id===model?.connectionRef),
            label:title(target?.connection?.displayName??connection?.displayName,model?.modelId,'')};
        try {
            if(!profile) throw new ConnectionError('请先在原生助手（A 抽屉）选择模型并保存一次。');
            if(!configured(model)) throw new ConnectionError('请选择一个酒馆模型目标。');
            if(isTarget(model)) {
                if(!entries) throw new ConnectionError(unavailable);
                if(!target) throw new ConnectionError('助手使用的模型目标已不存在，请在「设置 → API 连接」重新选择。');
                if(target.issue) throw new ConnectionError(target.issue);
            }
            if(!connection) throw new ConnectionError(isTarget(model)?resync:'未找到助手的原生连接，请重新选择模型目标。');
            const route=connectionRoute(connection,model,proxies);
            // The Session modelId is a snapshot, not necessarily today's target.model.
            // Use the saved model, but never reuse an orphaned URL or credential.
            if(target && connectionRoute(target.connection,model,proxies).key!==route.key)
                throw new ConnectionError(resync);
            data.route=route;
            data.label=title(target?.connection.displayName??connection.displayName,model.modelId,route.fields.chat_completion_source);
            if(typeof context().ChatCompletionService?.sendRequest!=='function') throw new ConnectionError(unavailable);
        } catch(error) {data.issue=safe(error);}
        return data;
    }

    async function apply(baseline,item) {
        let attempted=false;
        try {
            return await editProfile(api,async sessions=>{
                if(!item?.key || item.issue || !baseline || !canSave()) throw new ConnectionError(stale);
                const read=await catalog();
                const [{activeRuns},{profile}]=await Promise.all([sessions.list(),sessions.profile.load()]);
                if(!Array.isArray(activeRuns) || activeRuns.length || busy())
                    throw new ConnectionError('有任务正在运行，请等助手、导演和酒馆空闲后再切换。');
                const current=read().entries?.find(entry=>entry.ref===item.ref);
                if(!profile || profile.id!==baseline.id || !sameModel(profile.model,baseline.model) ||
                    current?.issue || current?.key!==item.key) throw new ConnectionError(stale);
                const next={...profile,model:current.model};
                const expected=JSON.stringify(next,sorted);
                attempted=true;
                await sessions.profile.save(next);
                const {profile:saved}=await sessions.profile.load();
                if(!sameModel(saved?.model,current.model) || JSON.stringify({...saved,model:next.model},sorted)!==expected)
                    throw new Error();
                const checked=await snapshot(saved);
                if(!checked.route || checked.target?.key!==item.key) throw new Error();
                return saved;
            });
        } catch(error) {
            throw new ConnectionError(attempted?'保存结果未确认，请刷新核对助手连接。没有自动重试。':safe(error));
        }
    }

    // Only labels and opaque indexes reach the local controls. No profile or
    // connection details are exposed via diagnostics or the tool catalog.
    async function view(profile) {
        if(profile===undefined) {
            try {profile=(await sessions().profile.load()).profile;}
            catch {throw new ConnectionError(unavailable);}
        }
        const {entries,target,label,issue,route}=await snapshot(profile);
        const choices=(entries??[]).map(item=>({label:item.label,disabled:Boolean(item.issue)}));
        const selected=target && !target.issue && sameModel(profile.model,target.model)?entries.indexOf(target):-1;
        const baseline=profile?{id:profile.id,model:{...profile.model}}:null;
        return {label,issue,choices,selected,ready:!issue,aligned:Boolean(route && selected!==-1),
            canApply:Boolean(profile && canSave() && entries),hasCatalog:Boolean(entries),
            modelChanged:Boolean(target && !target.issue && selected===-1),
            apply:index=>apply(baseline,entries?.[index])};
    }

    async function summary() {
        let profile;
        try {profile=(await sessions().profile.load()).profile;} catch {return null;}
        const {entries,issue,route,stored}=await snapshot(profile);
        return {profileConfigured:configured(profile?.model),targetCount:entries?.length??null,
            selectableCount:entries?.filter(item=>!item.issue).length??null,
            connectionStored:stored,bindingResolved:Boolean(route),directorReady:!issue,
            canSelect:Boolean(profile && entries?.some(item=>!item.issue) && canSave()),
            nativeSettingsAvailable:nativeSettingsAvailable()};
    }

    async function checked(signal,pinned) {
        signal.throwIfAborted();
        try {
            const {profile}=await sessions().profile.load();
            const state=await snapshot(profile);
            // The native drawer is independent of the workbench's busy lock.
            // It may have switched the binding while TT was loading the route.
            if(pinned && !sameModel(profile?.model,(await sessions().profile.load()).profile?.model))
                throw new ConnectionError(changed);
            signal.throwIfAborted();
            if(savingProfile(api)) throw new ConnectionError('助手配置正在保存，请稍后再试。');
            if(state.issue) throw new ConnectionError(state.issue);
            if(pinned && state.route.key!==pinned) throw new ConnectionError(changed);
            return state;
        } catch(error) {
            signal.throwIfAborted();
            throw new ConnectionError(safe(error));
        }
    }
    // Pin one destination for a whole director action, including multi-batch
    // planning and auto-play. Check again before sending and before using a reply.
    async function begin(signal) {
        const pinned=(await checked(signal)).route.key;
        return async request=>{
            const {route,proxies}=await checked(signal,pinned);
            const result=await sendQuiet(context().ChatCompletionService,route,proxies,request,signal);
            await checked(signal,pinned);
            return result;
        };
    }
    return {view,summary,begin};
}

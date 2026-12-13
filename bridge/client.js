import { checkedTool } from '../catalog.js';
import { MODES, LIMIT_MS, BridgeFault, checkBridgeTool } from './contract.js';

// One ephemeral rendezvous per tool call. Only a valid ticket can cause a
// request off the app origin. Never expose tickets or raw exceptions in UI.
const link = new URL('../runtime.link.json', import.meta.url);
const requestOptions = { cache:'no-store', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer' };
const validSecret = value=>typeof value==='string' && /^[a-f0-9]{48}$/.test(value);
const valid = ticket=>[1,2].includes(ticket?.v) && Number.isInteger(ticket.port) && ticket.port>=1024 && ticket.port<=65535 &&
    Number.isSafeInteger(ticket.until) && ticket.until>Date.now() && ticket.until<=Date.now()+(ticket.v===1?20000:LIMIT_MS) &&
    validSecret(ticket.key) && validSecret(ticket.proof) && ticket.key!==ticket.proof;

// Exported for an isolated loopback self-test. Caller cannot choose the host or
// pass arbitrary handler names; the local and remote surfaces use the same schema.
export async function consume(ticket,{execute,signal,request=fetch,onTool=()=>{},beforeReply=()=>{},
    mode='read',grantSignal}) {
    if (!valid(ticket)) return false;
    const {key,proof,port,until}=ticket;
    const lifetime=AbortSignal.any([signal,AbortSignal.timeout(Math.max(1,until-Date.now()))]);
    async function post(path,body) {
        lifetime.throwIfAborted();
        const response=await request('http://127.0.0.1:'+port+'/'+path,{
            ...requestOptions,method:'POST',signal:lifetime,
            headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({key,...body}),
        });
        if (response.status===409 && path==='take') throw Error('already-claimed');
        if (!response.ok) throw Error('连接已失效');
        return response;
    }
    const job=await (await post('take',{})).json();
    if (job?.proof!==proof || Date.now()>=until) throw Error('请求校验失败');
    // Older servers can only ever request the original seven diagnostics.
    if(ticket.v===1) checkedTool(job.name,job.args,false);
    lifetime.throwIfAborted();
    const scope=grantSignal?AbortSignal.any([lifetime,grantSignal]):lifetime;
    let payload,tool,committing=false;
    async function beforeCommit() {
        scope.throwIfAborted();
        try {await beforeReply();} catch {throw new BridgeFault('stale');}
        scope.throwIfAborted();
        if(Date.now()>=until) throw new BridgeFault('stale');
        committing=true;
    }
    try {
        tool=checkBridgeTool(job.name,job.args,mode);
        scope.throwIfAborted();
        onTool(tool);
        const cancelled=new Promise((_,reject)=>scope.addEventListener('abort',()=>reject(scope.reason),{once:true}));
        const data=await Promise.race([execute(tool.name,job.args,{source:'codex',signal:scope,beforeCommit}),cancelled]);
        scope.throwIfAborted();
        payload={ok:true,data:data??null};
        if (new TextEncoder().encode(JSON.stringify(payload)).byteLength>500000) payload={ok:false};
    } catch(error) {
        payload={ok:false,code:error instanceof BridgeFault?error.code:
            committing && tool?.write?'unknown':scope.aborted?'stale':'failed'};
    }
    lifetime.throwIfAborted();
    await beforeReply();
    if (Date.now()>=until) throw Error('请求已过期');
    if(grantSignal?.aborted) payload={ok:false,code:committing && tool?.write?'unknown':'stale'};
    await post('done',{proof,payload});
    return payload.ok;
}

export function createBridge({execute,onState=()=>{},request=fetch,locks=globalThis.navigator?.locks,preferences}) {
    let active=null, timer, seen,missing=false,owner=false,mode='off',grant;
    let localChoice='read';
    const remembered=()=>preferences?preferences.mode():localChoice;
    const emit=(status,message)=>onState({status,message});
    const waiting=()=>emit('waiting','正在此窗口接收本机 Codex 请求。');
    const standby=()=>emit('waiting','另一个酒馆窗口正在接收请求，请在那个窗口调整权限。');
    function applyMode(next) {
        if(!active || mode===next) return;
        // Revoke a pending proposal even if the user immediately switches back.
        grant.abort();
        grant=new AbortController();
        mode=next;
        if(owner) waiting();
        else standby();
    }
    function stop() {
        clearTimeout(timer);
        owner=false;
        mode='off';
        grant?.abort();
        active?.abort();
        active=null;
        emit('off','本机调试桥已关闭。');
    }
    async function readLink(signal) {
        const res=await request(link.href,{...requestOptions,signal:AbortSignal.any([signal,AbortSignal.timeout(4500)])});
        if (!res.ok) throw Error('ticket');
        return res.json();
    }
    // Closing the MCP caller clears its ticket. Stop a slow reader promptly and
    // never POST its result to a loopback port that may have been reused.
    async function inspect(ticket,signal,access) {
        const call=new AbortController();
        const scope=AbortSignal.any([signal,call.signal]);
        let heartbeat;
        async function confirm() {
            const current=await readLink(scope);
            if (!valid(current) || current.key!==ticket.key || current.proof!==ticket.proof ||
                current.port!==ticket.port || current.v!==ticket.v || current.until!==ticket.until) call.abort();
            scope.throwIfAborted();
        }
        async function watch() {
            try {await confirm();} catch {call.abort();}
            if (!scope.aborted) heartbeat=setTimeout(watch,500);
        }
        try {
            heartbeat=setTimeout(watch,500);
            return await consume(ticket,{execute,signal:scope,request,beforeReply:confirm,...access,
                onTool:tool=>emit('working',(tool.confirm?'请求确认：':'正在检查：')+tool.title)});
        } catch(error) {
            if (call.signal.aborted) return null;
            throw error;
        } finally {clearTimeout(heartbeat);call.abort();}
    }
    async function poll(controller) {
        if (active!==controller) return;
        const {signal}=controller;
        let delay=1200;
        try {
            const access={mode,grantSignal:grant.signal};
            const ticket=await readLink(signal);
            if (missing && !signal.aborted) {missing=false;waiting();}
            if (signal.aborted || !valid(ticket) || ticket.key===seen) return;
            seen=ticket.key;
            delay=100;
            const ok=await inspect(ticket,signal,access);
            if (signal.aborted || access.grantSignal.aborted) return;
            if (ok===null) waiting();
            else emit(ok?'success':'error',ok?'已响应请求，等待下一次连接。':'本次请求未通过。请核对当前模式或查看诊断事件。');
        } catch(error) {
            if (signal.aborted || missing) return;
            missing=delay!==100;
            emit('error',missing?'暂时无法读取连接标记，请确认已安装本机桥。':
                error.message==='already-claimed'?'另一个酒馆窗口已领取该请求。':
                error.name==='TypeError'?'无法连接本机。若系统询问本地网络权限，请允许 TT 后再试。':'本机请求已中断，等待下一次连接。');
        } finally {
            if (active===controller) timer=setTimeout(()=>poll(controller),delay);
        }
    }
    async function activate(controller) {
        const {signal}=controller;
        if (!locks?.request) {owner=true;waiting();return poll(controller);}
        // The first enabled TT window owns the diagnostic surface. Another
        // window can take over only after that page is closed or disconnects.
        const own=async lock=>{
            if (!lock || signal.aborted) return false;
            // The previous owner may have changed a preference just before
            // releasing the lock, ahead of the storage event in this window.
            if(preferences && !preferences.enabled()) {stop();return false;}
            mode=remembered();
            const released=new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
            owner=true;
            waiting();
            void poll(controller);
            await released;
            return true;
        };
        try {
            const name='tt-workbench:codex-bridge:v1';
            if (!await locks.request(name,{ifAvailable:true},own) && !signal.aborted) {
                standby();
                await locks.request(name,{signal},own);
            }
        } catch {
            if(!signal.aborted) emit('error','无法独占本机调试桥，请关闭其他窗口后重新开启。');
        }
    }
    return {
        get mode(){return mode;},
        get rememberedMode(){return remembered();},
        get enabled(){return Boolean(active);},
        get receiving(){return owner;},
        setMode(next) {
            if(!active || !owner || !MODES.includes(next)) throw new BridgeFault('unavailable');
            if(mode===next) return;
            try {preferences?.remember(next);}
            catch(error) {
                if(preferences.enabled() && remembered()==='read') applyMode('read');
                else stop();
                throw error;
            }
            localChoice=next;
            applyMode(next);
        },
        syncMode(){applyMode(remembered());},
        start() {
            if (active) return;
            active=new AbortController();
            mode=remembered();
            grant=new AbortController();
            missing=false;
            void activate(active);
        },
        stop,
    };
}

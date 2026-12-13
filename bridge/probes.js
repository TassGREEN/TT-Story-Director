import { BridgeFault, captureSetter, parseScript } from './contract.js';

const missing=()=>{throw new BridgeFault('unavailable');};
const number=value=>Number.isSafeInteger(value) && value>=0?value:missing();
const flag=value=>typeof value==='boolean'?value:missing();

// A method selector is not a path into __TAURITAVERN__. Filter each DTO
// explicitly; e.g. windowInfo.chatRef contains the user's character/chat name.
async function nativeRead(api,method) {
    switch(method) {
        case 'chat.current.windowInfo': {
            const data=await api?.chat?.current?.windowInfo?.();
            if(!['character','group'].includes(data?.chatKind)) return missing();
            return {chatKind:data.chatKind,totalCount:number(data.totalCount),
                windowLength:number(data.windowLength),windowStartIndex:number(data.windowStartIndex)};
        }
        case 'worldInfo.getLastActivation': {
            const batch=await api?.worldInfo?.getLastActivation?.();
            if(batch===null) return {activated:null};
            if(!Array.isArray(batch?.entries)) return missing();
            return {activated:batch.entries.length};
        }
        case 'dev.frontendLogs.getConsoleCaptureEnabled':
            return {enabled:flag(await api?.dev?.frontendLogs?.getConsoleCaptureEnabled?.())};
        case 'dev.llmApiLogs.getKeep':
            return {keep:number(await api?.dev?.llmApiLogs?.getKeep?.())};
        default:throw new BridgeFault('invalid');
    }
}

export async function nativeCall({api,review},{method,enabled}) {
    if(method!==captureSetter) return review({title:'调用 TT 只读接口？',
        detail:method+'\n只返回计数、类型或开关值，不包含原始数据。',confirmLabel:'允许查询'},
        ()=>nativeRead(api,method));
    const logs=api?.dev?.frontendLogs;
    if(typeof logs?.setConsoleCaptureEnabled!=='function') return missing();
    const read=async()=>flag(await logs.getConsoleCaptureEnabled?.());
    const before=await read();
    if(before===enabled) return {enabled,changed:false};
    return review({title:(enabled?'开启':'关闭')+' TT 控制台采集？',confirmLabel:'更改采集设置',
        detail:method+'：'+before+' → '+enabled+'\n这是持久化的本机设置。日志可能包含私人数据，调试完成后请恢复原设置。'},
    async check=>{
        if(await read()!==before) throw new BridgeFault('stale');
        await check();
        try {
            await logs.setConsoleCaptureEnabled(enabled);
            if(await read()!==enabled) throw new BridgeFault('unknown');
        } catch {throw new BridgeFault('unknown');}
        return {enabled,changed:true};
    });
}

function delay(ms,signal) {
    return new Promise((resolve,reject)=>{
        signal.throwIfAborted();
        const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
        function abort(){clearTimeout(timer);reject(new BridgeFault('stale'));}
        signal.addEventListener('abort',abort,{once:true});
    });
}

// Small, bounded diagnostic language: no eval, host object walks, loops,
// dynamic imports, arbitrary URLs, file reads or nested control operations.
export async function runScript({api,review,read,signal},{script}) {
    const steps=parseScript(script);
    return review({title:'运行这段诊断脚本？',detail:'按顺序采集只读快照，不写设置、不访问消息正文或原始日志。',
        preview:script,confirmLabel:'运行一次'},async()=>{
        const samples=[];
        const start=Date.now();
        for(const step of steps) {
            signal.throwIfAborted();
            if(step.op==='wait') {await delay(step.ms,signal);continue;}
            const data=step.op==='native'?await nativeRead(api,step.method):await read(step.op,step.args);
            samples.push({op:step.method||step.op,elapsedMs:Date.now()-start,data});
        }
        return {samples};
    });
}

// Best-effort defense in depth. Only the exact, bounded text shown in a
// local confirmation dialog may leave the page. Never include the log target.
export function redact(value,limit) {
    return value.slice(0,8192)
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,' ')
        .replace(/^.*(?:authorization|bearer\s|basic\s+[a-z0-9+/]+=*|password|passwd|private[_ -]?key|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|cookie|secret|密钥|密码|令牌|(?:key|token)\s*["']?\s*[:=]).*$/gim,'[已隐藏敏感行]')
        .replace(/(?:https?|wss?|file):\/\/\S+|[a-z]:[\\/]\S+|(?:\/(?:home|Users|mnt)\/)\S+/ig,'[地址]')
        .replace(/\b(?:sk-|AIza|ghp_|eyJ)[a-z0-9._/-]+|[a-z0-9+_/-]{32,}={0,2}/ig,'[已隐藏]')
        .slice(0,limit);
}

export async function logDetails({api,review},{source,limit=5}) {
    const entries=[],unavailable=[];
    for(const key of source?[source]:['frontend','backend']) {
        try {
            const rows=key==='frontend'?await api.dev.frontendLogs.list({limit:80}):await api.dev.backendLogs.tail({limit:80});
            if(!Array.isArray(rows)) throw new BridgeFault('unavailable');
            for(const row of rows) {
                const level=String(row?.level).toLowerCase();
                if(!['warn','error'].includes(level) || typeof row.message!=='string') continue;
                entries.push({source:key,at:Number.isSafeInteger(row.timestampMs)?row.timestampMs:0,level,
                    message:redact(row.message,400)});
            }
        } catch {unavailable.push(key);}
    }
    if(unavailable.length===(source?1:2)) return missing();
    const result={entries:entries.sort((a,b)=>b.at-a.at).slice(0,limit),unavailable};
    if(!entries.length) return result;
    return review({title:'把这些日志片段交给 Codex？',confirmLabel:'发送所示片段',
        detail:'已尝试遮盖凭据与地址，但可能还有隐私信息。请核对下面将发送的全部内容。',
        preview:JSON.stringify(result,null,2)},()=>result);
}

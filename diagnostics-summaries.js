import { VERSION } from './catalog.js';
import { DiagnosticError, hasBai, pluginIds, HELPER, TEMPLATE } from './diagnostics-plugins.js';
import { directorStatus } from './director-dock.js';

export function status(api,extensions,busy,reloadRequired) {
    const director=directorStatus();
    const capabilities = {
        sessions: typeof api?.agent?.sessions?.send === 'function',
        tools: typeof api?.agent?.tools?.register === 'function',
        extensions: Array.isArray(extensions?.extensionNames) && typeof extensions.findExtension === 'function' &&
            typeof extensions.getExtensionManifest === 'function',
        frontendLogs: typeof api?.dev?.frontendLogs?.list === 'function',
        backendLogs: typeof api?.dev?.backendLogs?.tail === 'function',
        requests: typeof api?.dev?.llmApiLogs?.index === 'function',
        worldInfo: typeof api?.worldInfo?.getLastActivation === 'function',
        baibai: hasBai(), director: director.source==='builtin' || director.loaded,
    };
    const missing = Object.keys(capabilities).filter(name=>!capabilities[name]);
    return {version:VERSION,busy:Boolean(busy()),capabilities,missing,reloadRequired,director};
}

const instant = n => Number.isSafeInteger(n) && n>0 && n<=8640000000000000 ? n : 0;
const latest = (a,b) => b.at-a.at;

export async function requests(api) {
    const index = await api?.dev?.llmApiLogs?.index({limit:30});
    if (!Array.isArray(index)) throw new DiagnosticError('TT 模型请求索引不可用。');
    // No calls to getPreview/getRaw. Keep only scalar timing and outcome fields.
    const requests = index.filter(row => typeof row?.ok === 'boolean').map(row=>({
        at:instant(row.timestampMs), ok:row.ok, stream:row.stream === true,
        durationMs:Number.isFinite(row.durationMs) && row.durationMs >= 0 ? Math.round(row.durationMs) : null,
    })).sort(latest).slice(0,30);
    const timed = requests.filter(r=>r.durationMs!==null);
    const averageMs = timed.length ? Math.round(timed.reduce((sum,r)=>sum+r.durationMs,0)/timed.length) : null;
    return {total:requests.length,failed:requests.filter(r=>!r.ok).length,averageMs,requests};
}

const categories = [
    [/cannot read properties|TypeError/i,'TypeError'],
    [/ReferenceError|is not defined/i,'ReferenceError'],
    [/SyntaxError|unexpected token/i,'SyntaxError'],
    [/AbortError|aborted|取消请求/i,'请求中止'],
    [/timed? ?out|超时/i,'超时'],
    [/not authorized|unauthorized|forbidden|(?:http|status)\s*:?\s*(?:401|403)\b|权限不足/i,'授权失败'],
    [/(?:http|status)\s*:?\s*429\b|rate limit|限流/i,'请求限流'],
    [/failed to fetch dynamically imported module|stylesheet load|script load|failed to load extension|could not activate extension|missing required/i,'扩展加载'],
    [/network|failed to fetch|connection refused|连接失败/i,'网络连接'],
    [/json|parse error|解析失败/i,'数据解析'],
    [/storage|filesystem|permission denied|写入失败/i,'存储读写'],
    [/model|completion|provider|模型请求/i,'模型调用'],
];
const commonFiles = new Set(['index.js','script.js','app.js','main.js','main.rs','extensions.js','openai.js','tauri-bridge.js','world-info.js','events.js','lib.js']);
function logSignature(row,source,known) {
    const level = typeof row?.level === 'string' && row.level.toLowerCase();
    if (level !== 'warn' && level !== 'error') return null;
    const msg = typeof row.message === 'string' ? row.message.slice(0,8192) : '';
    const category = categories.find(([pattern])=>pattern.test(msg))?.[1] || '其他';
    // Only return matching known IDs and a code location. Never use raw log text,
    // stack frames, URLs, a decoded URL query, or an arbitrary filename as output.
    // TT's frontend capture uses "3p:<folder>" and URL-encodes some folders.
    // Resolve to the discovered ID only; never expose the log target itself.
    const plugin = known.find(({id,encoded})=>row.target==='3p:'+id.slice(12) || row.target==='3p:'+encoded.slice(12) ||
        msg.includes(id+'/') || msg.includes(encoded+'/') || msg.includes('"'+id+'"') || msg.includes('['+id+']'))?.id ?? null;
    const frame = msg.match(/(?:^|[/\\(\s])([a-z0-9_.-]{1,80}\.(?:[cm]?[jt]sx?|rs))(?:[?#][^:\s]*)?:(\d{1,7})(?::(\d{1,6}))?(?:\b|$)/i);
    const file = frame && commonFiles.has(frame[1]) ? frame[1] : null;
    const line = frame ? Number(frame[2]) : null;
    const column = frame?.[3] ? Number(frame[3]) : null;
    return {source,level,category,plugin,file,line,column};
}

export async function logs(api,extensions) {
    const available = await Promise.allSettled([
        (async()=>api?.dev?.frontendLogs?.list({limit:160}))(),
        (async()=>api?.dev?.backendLogs?.tail({limit:100}))(),
    ]);
    const known = pluginIds(extensions).map(id=>({id,encoded:'third-party/'+encodeURIComponent(id.slice(12))}));
    const grouped = new Map(), unavailable = [];
    for (const [i,source] of ['frontend','backend'].entries()) {
        const rows = available[i].value;
        if (!Array.isArray(rows)) {unavailable.push(source);continue;}
        for (const row of rows) {
            const entry = logSignature(row,source,known);
            if (!entry) continue;
            const key = JSON.stringify(entry);
            const group = grouped.get(key) || {...entry,count:0,at:0};
            group.count++;
            group.at = Math.max(group.at,instant(row.timestampMs));
            grouped.set(key,group);
        }
    }
    return {groups:[...grouped.values()].sort(latest).slice(0,50),unavailable};
}

// Only the existing frontend buffer, and only if the caller may use tt_logs.
// Grouping is page-wide evidence, never an attribution to a particular floor.
export async function formatWarnings(api) {
    try {
        const rows=await api?.dev?.frontendLogs?.list({limit:160});
        if(!Array.isArray(rows)) return '';
        const known=[HELPER,TEMPLATE].map(id=>({id,encoded:id}));
        const counts=new Map();
        for (const row of rows.slice(0,160)) {
            const item=logSignature(row,'frontend',known);
            if(!item?.plugin) continue;
            const key=(item.plugin===HELPER?'酒馆助手':'提示词模板')+' '+item.category;
            counts.set(key,(counts.get(key)??0)+1);
        }
        return counts.size?'近期前端告警或错误（不一定来自本楼）：'+
            [...counts].slice(0,4).map(([type,n])=>type+' × '+n).join('，')+'。':'';
    } catch {return '';}
}

const chatId = ctx => ctx?.getCurrentChatId?.() || ctx?.chatId;
export async function memory(api,context) {
    const ctx = context(), id = chatId(ctx), chat = ctx?.chat;
    const result = {single:false,total:null,visible:null,available:hasBai(),
        summaries:null,missing:null,chars:null,activated:null,note:''};
    if (!id || ctx?.groupId || !Array.isArray(chat)) {
        result.note = '请先打开角色单聊。';
        return result;
    }
    result.single = true;
    result.total = chat.length;
    result.visible = chat.reduce((count,m)=>count+Number(Boolean(m && !m.is_system)),0);
    if (!result.available) result.note = '未检测到柏宝书 API v1。';
    else {
        try {
            const data = globalThis.STBaiBaiBook.getHistory({before:chat.length});
            const missing = data?.coverage?.missingAiFloors;
            if (data?.apiVersion!==1 || data?.chat?.id!==id || data.chat.groupId!==null ||
                (data.chat.characterName!==undefined && data.chat.characterName!==(ctx.name2?.trim()||null)) ||
                data.chat.length!==chat.length || data.before!==chat.length ||
                !Array.isArray(data.nodes) || typeof data.text !== 'string' || !Array.isArray(missing) ||
                data.coverage.complete!==(missing.length===0) ||
                !missing.every(n=>Number.isInteger(n) && n>=0 && n<chat.length)) {
                result.note = '柏宝书数据与当前聊天不符，未统计。';
            } else {
                result.summaries = data.nodes.length;
                result.chars = data.text.length;
                result.missing = missing.length;
                result.note = '统计整个单聊。刚生成的角色回复可能还没有摘要。';
            }
        } catch {
            result.note = '柏宝书暂时无法读取，请稍后重试。';
        }
    }
    // TT stores the latest activation for the page, not per chat. It exposes no chat ID.
    try {
        const batch = await api?.worldInfo?.getLastActivation();
        if (Array.isArray(batch?.entries)) result.activated = batch.entries.length;
    } catch {
        result.note += '本页上次世界书激活结果不可用。';
    }
    const now = context();
    if (now?.groupId || chatId(now)!==id || now.characterId!==ctx.characterId ||
        now.chat!==chat || now.chat.length!==result.total)
        throw new DiagnosticError('聊天已发生变化，请重新检查。');
    return result;
}

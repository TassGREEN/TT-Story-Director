// Director-only, read-only worldbook references. Do not run the host activation scanner,
// substitute macros, execute scripts, or copy character/persona/chat-specific books.
export const WORLD_LIMITS=[12000,30000,60000,120000,200000];
const uniqueNames=values=>Array.isArray(values)?[...new Set(values.filter(v=>typeof v==='string' && v.trim()))]:[];

export function normalizeWorldSettings(value={}) {
    return {
        mode:['off','all','selected'].includes(value?.mode)?value.mode:'off',
        names:uniqueNames(value?.names),
        entries:value?.entries==='constant'?'constant':'enabled',
        limit:WORLD_LIMITS.includes(value?.limit)?value.limit:30000,
    };
}

export function mountedNames(provider) {
    if (typeof provider?.names!=='function') throw Error('当前 TT 无法读取全局挂载列表。');
    const names=provider.names();
    if (!Array.isArray(names)) throw Error('TT 的全局世界书尚未加载。请刷新列表后再试。');
    return uniqueNames(names);
}

function targets(settings,mounted) {
    if (settings.mode==='all') return {names:mounted,missing:[]};
    const selected=new Set(settings.names);
    return {names:mounted.filter(name=>selected.has(name)),missing:settings.names.filter(name=>!mounted.includes(name))};
}

function entriesOf(data,book,mode) {
    if (!data?.entries || typeof data.entries!=='object')
        throw Error('世界书「'+book+'」缺少有效条目。');
    const entries=[];
    for (const [id,row] of Object.entries(data.entries)) {
        if (!row || typeof row!=='object' || row.disable || typeof row.content!=='string' || !row.content.trim()) continue;
        if (mode==='constant' && row.constant!==true) continue;
        entries.push({
            uid:String(row.uid??id),
            标题:typeof row.comment==='string'?row.comment:'',
            关键词:uniqueNames(row.key),
            常驻:row.constant===true,
            正文:row.content,
        });
    }
    return entries;
}

export async function readGlobalWorldbooks(provider,value,signal) {
    const settings=normalizeWorldSettings(value);
    if (settings.mode==='off') return {books:[],count:0,chars:0,missing:[]};
    signal?.throwIfAborted();
    const {names,missing}=targets(settings,mountedNames(provider));
    if (settings.mode==='selected' && !names.length)
        throw Error('没有已勾选且仍处于全局挂载状态的世界书，请重新选择或关闭读取。');
    if (!names.length) return {books:[],count:0,chars:0,missing};
    if (typeof provider?.load!=='function') throw Error('当前 TT 无法读取世界书正文。');
    const books=[];
    for (const name of names) {
        signal?.throwIfAborted();
        let data;
        try {data=await provider.load(name);}
        catch(e) {throw Error('读取世界书「'+name+'」失败：'+(e?.message||'未知错误'));}
        signal?.throwIfAborted();
        books.push({世界书:name,条目:entriesOf(data,name,settings.entries)});
    }
    // The mounted set can change while a disk read is pending. Never forward a
    // book that is no longer allowed; require a fresh operation instead.
    const after=targets(settings,mountedNames(provider)).names;
    if (JSON.stringify(after)!==JSON.stringify(names))
        throw Error('读取期间全局挂载发生变化，请重新操作。未向导演发送本次资料。');
    const chars=JSON.stringify(books).length;
    if (chars>settings.limit)
        throw Error('世界书资料共 '+chars+' 字符，超过 '+settings.limit+' 字符上限。请减少所选书籍、选择仅常驻条目或提高上限；未截断或发送。');
    return {books,count:books.reduce((n,b)=>n+b.条目.length,0),chars,missing};
}

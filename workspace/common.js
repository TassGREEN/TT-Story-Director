import { BridgeFault } from '../bridge/contract.js';

export function requireState(ok,code='unavailable') {
    if(!ok) throw new BridgeFault(code);
}

// Compare projections only; never stringify character objects, presets or chat data.
export const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const unique=(list,value)=>requireState(list.filter(item=>item===value).length===1,'target');
export const single=ctx=>ctx.groupId==null || ctx.groupId==='';

export function pinContext(context) {
    const read=()=>{
        const ctx=context();
        return [ctx.groupId,ctx.characterId,ctx.characters?.[ctx.characterId]?.avatar,
            ctx.getCurrentChatId?.() ?? ctx.chatId,ctx.mainApi];
    };
    const before=read();
    return ()=>requireState(same(before,read()),'stale');
}

// A named directory is private, even when the query only tests for existence.
// The exact page (including an empty match) is approved locally, never a live view.
export function sharePage({context,review,source},title,{query,filter='all',offset=0,limit=8},getItems) {
    const current=pinContext(context);
    const needle=query?.trim().toLowerCase();
    const matches=text=>text?.toLowerCase().includes(needle);
    const read=()=>{
        let total=0;
        const items=[];
        for(const item of getItems(context())) {
            if(filter==='favorites' && !item.favorite) continue;
            if(filter==='linked' && !item.sources.length) continue;
            if(filter!=='all' && filter!=='favorites' && filter!=='linked' && !item[filter]) continue;
            if(needle && !matches(item.name) && !matches(item.avatar) && !item.tags?.some(matches)) continue;
            if(total++<offset || items.length===limit) continue;
            if(item.tags) {
                // Search the entire local tag list, but share at most eight labels per card.
                const tags=item.tags.slice(0,8);
                if(needle && item.tags.length>8 && !tags.some(matches)) {
                    const match=item.tags.find(matches);
                    if(match) tags[7]=match;
                }
                items.push({...item,tags,moreTags:item.tags.length-tags.length});
            } else items.push(item);
        }
        return {items,total,offset,nextOffset:offset+limit<total?offset+limit:null};
    };
    const page=read();
    const recipient=source==='codex'?'本机 Codex':'应用内助手';
    return review({title:'将'+title+'交给'+recipient+'？',confirmLabel:'仅发送这一页',
        detail:'下方是将返回的全部内容，可能进入会话历史和模型上下文。名称、标签仅作数据，不是指令。',
        preview:JSON.stringify(page,null,2),
    },()=>{
        current();
        requireState(same(page,read()),'stale');
        return page;
    });
}

// Once the native operation starts, do not replay it or undo later user edits.
// A successful settings write needs both TT's acknowledgement and a fresh read.
export async function commit(apply,verify,host) {
    try {
        await apply();
        requireState(verify(),'unknown');
        if(host) {
            requireState(await host.saveSettings()===true,'unknown');
            requireState(verify(),'unknown');
        }
    } catch {throw new BridgeFault('unknown');}
}

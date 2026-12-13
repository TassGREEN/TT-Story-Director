import {FixError,insist,roleReply} from './targets.js';

const stale='单聊、楼层或当前版本已变化，未写入。请重新指定。';
const conflict='当前版本与存档不一致，请在酒馆核对该楼后再试。';
const pending='酒馆正在生成、编辑、保存或执行其他任务，请稍后再试。';
const unconfirmed='保存结果未确认。请检查原聊天，不要自动重试。';

export function room(ctx) {
    const chatId=ctx.getCurrentChatId?.() || ctx.chatId;
    const avatar=ctx.characters?.[ctx.characterId]?.avatar;
    if(!chatId || !avatar || (ctx.groupId!=null && ctx.groupId!=='') || !Array.isArray(ctx.chat)) return '';
    return JSON.stringify([avatar,chatId]);
}

export function idle(ctx,host,busy,readOnly=false) {
    insist(room(ctx),'请先打开角色单聊，暂不支持群聊。');
    if(!readOnly) insist(typeof ctx.saveChat==='function','当前酒馆无法保存聊天，未执行校正。');
    const swipe=ctx.swipe?.state?.();
    insist(!busy() && !host.isChatSaving && !host.canSubmitAgentGuidance?.('x') &&
        (!swipe || swipe==='none') && !globalThis.document?.querySelector?.(
            'dialog[open], #curEditTextarea, .reasoning_edit_textarea, .mes_edit_textarea, #chat .edit_textarea') &&
        !globalThis.document?.getElementById?.('tt-workbench')?.shadowRoot?.querySelector?.('dialog[open]'),pending);
}

function snapshot(chat,id) {
    const msg=chat[id],swipe=msg?.swipe_id;
    insist(roleReply(msg),stale);
    if(msg.swipes!=null) {
        insist(Array.isArray(msg.swipes) && Number.isSafeInteger(swipe) && swipe>=0 &&
            swipe<msg.swipes.length && (msg.swipes[swipe]===msg.mes ||
                (msg.tt_swipe_cold && msg.swipes[swipe]==null)),conflict);
    } else insist(swipe==null,conflict);
    return {id,msg,swipe,count:msg.swipes?.length,before:msg.mes};
}
function present(chat,row,expected) {
    const {id,msg,swipe,count}=row;
    return chat[id]===msg && roleReply(msg) && msg.mes===expected && msg.swipe_id===swipe &&
        msg.swipes?.length===count && (count===undefined || msg.swipes[swipe]===expected);
}

export function canUndo(ctx,entry) {
    return Boolean(entry && entry.key===room(ctx) && entry.chat===ctx.chat &&
        entry.rows.every(row=>present(ctx.chat,row,row.after)));
}

// Pin references, not just numbers. Navigating to a different chat, sorting
// messages, regenerating, editing or switching a swipe invalidates this batch.
export function pin(ctx,opts) {
    const key=room(ctx),chat=ctx.chat,count=chat.length;
    const rows=opts.ids.map(i=>snapshot(chat,i));
    const reference=opts.reference===undefined?null:snapshot(chat,opts.reference);
    function check(current) {
        insist(key && room(current)===key && current.chat===chat && chat.length===count &&
            rows.every(row=>present(chat,row,row.before)) &&
            (!reference || present(chat,reference,reference.before)),stale);
    }
    async function hydrate(host,current) {
        for(const row of [...rows,...(reference?[reference]:[])]) {
            if(!row.msg.tt_swipe_cold) continue;
            insist(current().chat===chat && room(current())===key && chat[row.id]===row.msg,stale);
            insist(typeof host.hydrateChatMessageSwipes==='function' &&
                await host.hydrateChatMessageSwipes(row.id) && !row.msg.tt_swipe_cold,conflict);
        }
        check(current());
    }
    function changed(edits) {
        insist([...edits.keys()].every(id=>opts.ids.includes(id)),stale);
        return {key,chat,rows:rows.filter(row=>edits.has(row.id)).map(row=>({...row,after:edits.get(row.id)}))};
    }
    return {check,hydrate,changed};
}

// Invalidate only derived data tied to this exact text, including the active
// swipe's cached projection. Never run macro substitution, regenerate a reply,
// copy another swipe's metadata or edit any MVU / extension variables.
const derived=['display_text','token_count','reasoning_signature','native','provider_replay','prompt_cache'];
function mutate(ctx,rows,rollback) {
    function set(obj,key,value,remove=false) {
        const own=Object.hasOwn(obj,key);
        if(remove && !own) return;
        const old=obj[key];
        if(remove) delete obj[key];
        else obj[key]=value;
        rollback.push(()=>{
            if(remove?Object.hasOwn(obj,key):obj[key]!==value) return;
            if(own) obj[key]=old;
            else delete obj[key];
        });
    }
    if(ctx.chatMetadata && ctx.chatMetadata.tainted!==true) set(ctx.chatMetadata,'tainted',true);
    for(const {msg,after,swipe} of rows) {
        set(msg,'mes',after);
        if(swipe!=null) set(msg.swipes,swipe,after);
        const caches=new Set([msg.extra,swipe!=null?msg.swipe_info?.[swipe]?.extra:null]);
        for(const extra of caches) if(extra && typeof extra==='object') {
            for(const key of derived) set(extra,key,undefined,true);
        }
    }
}

async function repaint(context,host,entry) {
    for(const {id,msg,after} of entry.rows) {
        const ctx=context();
        if(!canUndo(ctx,entry) || msg.mes!==after) return false;
        if(typeof host.rerenderChatMessage==='function') host.rerenderChatMessage(id);
        else ctx.updateMessageBlock?.(id,msg);
        const event=ctx.eventTypes?.MESSAGE_UPDATED;
        if(host.finalizeMessageContent) await host.finalizeMessageContent(id,event);
        else if(event) await ctx.eventSource?.emit?.(event,id);
    }
    return canUndo(context(),entry);
}

// No await between the final compare, changing every target and starting TT's
// native save. A transport failure can be ambiguous: never retry or blindly
// roll back a field that has since been edited by another writer.
export async function commit(context,host,entry) {
    const ctx=context(),{chat,rows,key}=entry;
    insist(chat===ctx.chat && key===room(ctx) && rows.length &&
        rows.every(row=>present(chat,row,row.before)),stale);
    const rollback=[];
    try {
        mutate(ctx,rows,rollback);
        if(await ctx.saveChat()===false) throw Error();
    } catch {
        if(context().chat===chat && room(context())===key && rows.every(row=>
            chat[row.id]===row.msg && row.swipe===row.msg.swipe_id && [row.after,row.before].includes(row.msg.mes))) {
            for(const reverse of rollback.reverse()) {try {reverse();} catch { /* possibly read-only */ }}
        }
        throw new FixError(unconfirmed);
    }
    insist(canUndo(context(),entry),unconfirmed);
    try {return await repaint(context,host,entry);} catch {return false;}
}

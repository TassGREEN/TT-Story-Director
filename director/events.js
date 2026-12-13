// A room has one shared long-term direction. Its active event occupies the
// old v1 fields so existing plans, drafts and pending sends keep working.
// Inactive events are local bookmarks only, never inputs to a model request.
const valid=id=>Number.isSafeInteger(id) && id>0 && id<Number.MAX_SAFE_INTEGER;
const idOf=current=>current.eventId??1;
export const eventFields=['note','actor','direction','requirements','rounds','draft'];

export function eventTitle(row) {
    const outline=String(row.direction||'').trim().split(/[\r\n]/,1)[0].trimEnd();
    const label=Array.from(outline.slice(0,60));
    return '事件 '+idOf(row)+(label.length?' · '+label.slice(0,28).join('')+(label.length>28?'…':''):' · 未写大纲');
}

function intact(row) {
    if (!row || typeof row!=='object' || Array.isArray(row)) return false;
    const {messages,plan,offer}=row;
    if (messages!=null && (!Array.isArray(messages) || !messages.every(m=>typeof m?.text==='string'))) return false;
    if (plan!=null && (!Array.isArray(plan.steps) || !Number.isInteger(plan.done) || plan.done<0 ||
        plan.done>plan.steps.length || !plan.steps.every(step=>step && typeof step==='object'))) return false;
    return (offer==null || (offer.spec && typeof offer.spec==='object' && intact({plan:offer.plan}))) &&
        ['actor','note','direction','requirements','draft','arc','anchor'].every(k=>row[k]==null || typeof row[k]==='string');
}

export function eventList(data) {
    const active=idOf(data);
    const rows=data.otherEvents??[];
    const ids=new Set([active]);
    if(valid(active) && intact(data) && Array.isArray(rows) && rows.length<30 && rows.every(row=>{
        if(!valid(row?.eventId) || ids.has(row.eventId) || !intact(row) || row.otherEvents ||
            row.plan?.pending || row.offer || typeof row.direction!=='string') return false;
        ids.add(row.eventId);
        return true;
    })) return [...rows,data].sort((a,b)=>idOf(a)-idOf(b));
    throw Error('本聊天的事件记录不完整，未覆盖原记录。');
}

function takeEvent(data) {
    const fields=Object.fromEntries(eventFields.map(key=>[key,data[key]??'']));
    return {...fields,eventId:idOf(data),messages:data.messages??[],anchor:data.anchor??'',
        plan:data.plan??null,agreedRounds:data.agreedRounds??null};
}

// Compute the full replacement first. The caller saves it in ONE write before
// switching the UI. No event is dropped on quota failure or an invalid target.
export function moveEvent(data,action,id) {
    if(data.plan?.pending) throw Error('请先核对上次发送结果，再换事件。');
    if(data.offer) throw Error('还有待定方案，请先到「商量剧情」采用或放弃。');
    const list=eventList(data);
    const active=idOf(data);
    let others=list.filter(row=>idOf(row)!==active), next;
    if(action==='new') {
        if(![data.direction,data.requirements,data.draft,data.note].some(v=>v?.trim()) &&
            !data.messages?.length && !data.plan) throw Error('当前事件还是空白的，直接写就好。');
        if(list.length>=30) throw Error('本聊天已经有 30 个事件，请先整理不再需要的草稿。');
        const eventId=idOf(list.at(-1))+1;
        if(!valid(eventId)) throw Error('事件编号无效，原记录未变。');
        next={eventId,actor:data.actor,rounds:'10'};
    } else if(action==='open') next=others.find(row=>row.eventId===id);
    else if(action==='remove') next=others.find(row=>row.eventId>active)??others.at(-1);
    if(!next) throw Error('找不到要切换的事件，原记录未变。');
    others=others.filter(row=>row!==next);
    if(action!=='remove') others.push(takeEvent(data));
    return {...takeEvent(next),arc:data.arc??'',worldSettings:data.worldSettings,
        historySettings:data.historySettings,otherEvents:others,offer:null};
}

export function checkDirection(opts) {
    if(opts.arc?.trim() && !opts.direction?.trim())
        throw Error('长线只作方向。请先写「当前事件」或和导演商量这一段写到哪。');
}

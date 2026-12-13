import { excerpt } from './outline.js';

// Enrich only with identifiable transcript data; never require an exact match
// for the author's explicit confirmation.
function matchedTranscript(pending, rows) {
    const line=String(pending.line??'').trim();
    if (!line) return {};
    const matching=rows.filter(row=>row.role==='user' && String(row.text??'').trim()===line);
    const sent=matching.find(row=>row.floor===pending.count) ??
        (matching.length===1 && matching[0].floor>=pending.count ? matching[0] : null);
    if (!sent) return {};
    let reply;
    for (const row of rows.slice(rows.indexOf(sent)+1)) {
        if (row.role==='user') break;
        if (row.role==='assistant') reply=row;
    }
    const body=String(reply?.text??'').trim();
    return {sent:String(sent.text??'').trim(),
        reply:body && !/^\s*\[?(?:API\s*(?:错误|error)|请求失败|生成失败|error\s*[:：])/i.test(body)
            ? excerpt(body) : ''};
}

export function resolvePending(plan, mode, rows=[]) {
    if (!plan?.pending || !Number.isInteger(plan.done) || plan.done<0 || plan.done>=plan.steps.length)
        throw Error('没有待人工确认的轮次。');
    if (mode!=='complete' && mode!=='retry') throw Error('未知的恢复操作。');
    const next={...plan,steps:plan.steps.slice()};
    delete next.pending;
    if (mode==='retry') return next;
    const record=matchedTranscript(plan.pending,rows);
    next.steps[plan.done]={...plan.steps[plan.done],manual:true,
        sent:record.sent||'',
        reply:record.reply||'（人工确认完成，未自动匹配到完整回应。）'};
    next.done++;
    return next;
}

export function deleteRound(plan, index) {
    if (!plan || !Number.isInteger(index) || index<plan.done || index>=plan.steps.length)
        throw Error('只能删除尚未完成的轮次。');
    if (plan.pending && index===plan.done)
        throw Error('本轮结果待确认，请先选择人工确认、保留或跳过本轮。');
    const steps=plan.steps.filter((_,i)=>i!==index);
    // Only change the total. Do not make a stale outline look approved.
    let signature=plan.signature;
    try {
        const parts=JSON.parse(signature);
        if (Array.isArray(parts) && [4,5].includes(parts.length)) {
            parts[3]=steps.length;
            signature=JSON.stringify(parts);
        }
    } catch {}
    return {...plan,steps,signature};
}

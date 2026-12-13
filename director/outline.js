import { validateMessage } from './prompt.js';
import { checkDirection } from './events.js';

export function aim(value) {
    if (typeof value!=='string' || !value.trim() || value.length>300) throw Error('每轮目标应为 1–300 字。');
    return value.trim();
}

export function checkSteps(raw, first, last) {
    if (!Array.isArray(raw) || raw.length!==last-first+1)
        throw Error('导演没有按要求给出第 '+first+'–'+last+' 轮。请重试或提高输出上限。');
    return raw.map((row,i)=>{
        if (row?.round!==first+i) throw Error('分轮编号错乱，请重新编排。');
        return {goal:aim(row.goal),message:validateMessage(row.message)};
    });
}

export function excerpt(text) {
    return text.length>220 ? text.slice(0,100)+' … '+text.slice(-110) : text;
}

export function outlineContext(steps,done,total) {
    return {
        总轮数:total, 已完成轮数:done,
        实际进展:steps.slice(0,done).map((s,i)=>({
            轮:i+1, 实发:excerpt(s.sent||'')||(s.manual?'（人工确认，未自动匹配实发消息。）':''), 回应节选:s.reply,
            ...(s.manual?{记录来源:'人工确认'}:{}),
        })),
        待执行目标:steps.slice(done).map((s,i)=>({轮:done+i+1,目标:s.goal})),
    };
}

export function turnContext(plan,index) {
    const total=plan.steps.length;
    const current=plan.steps[index];
    return {...outlineContext(plan.steps,index,total), 本轮:index+1, 含本轮还剩:total-index,
        本轮目标:aim(current.goal), 本轮候选:validateMessage(current.message)};
}

export function signature(opts) {
    // Keep the exact signature of v1 plans until a long-term arc is set.
    const parts=[opts.actor,opts.direction,opts.requirements,opts.rounds];
    if(opts.arc?.trim()) parts.push(opts.arc.trim());
    return JSON.stringify(parts);
}

export function checkPlan(plan,opts) {
    if (plan.pending) throw Error('上次发送结果待人工确认。请在「编排与代写」确认、保留或跳过本轮。');
    if (plan.done>=plan.steps.length) throw Error('本段已跑完。请先新建计划。');
    if (plan.signature!==signature(opts))
        throw Error('大纲、要求、代写人或总轮数已变，请先重新编排。');
    for (const step of plan.steps.slice(plan.done)) {
        aim(step.goal);
        validateMessage(step.message);
    }
}

export function batchSize(tokens) {
    return Math.max(1,Math.min(12,Math.floor(tokens/340)));
}

// Build off-screen. A cancelled or malformed batch never replaces an approved plan.
export async function arrange(prior,opts,tokens,produce,signal,initial=null) {
    const done=prior?.done ?? 0;
    checkDirection(opts);
    if (!opts.direction.trim()) throw Error('请先填写当前事件，或从私聊提炼大纲。');
    if (opts.rounds<=done) throw Error('总轮数必须大于已完成轮数。也可以新建计划。');
    const steps=prior ? prior.steps.slice(0,done) : [];
    const batch=batchSize(tokens);
    if (initial!==null) {
        // Cover the initial batch in the private reply itself. Never silently retry a short reply.
        signal.throwIfAborted();
        const end=Math.min(opts.rounds,done+batch);
        const last=initial.length===opts.rounds-done ? opts.rounds : end;
        steps.push(...checkSteps(initial,done+1,last));
    }
    while (steps.length<opts.rounds) {
        signal.throwIfAborted();
        const first=steps.length+1;
        const last=Math.min(opts.rounds,first+batch-1);
        const raw=await produce({...outlineContext(steps,done,opts.rounds),起始轮:first,结束轮:last});
        signal.throwIfAborted();
        steps.push(...checkSteps(raw,first,last));
    }
    return {signature:signature(opts),steps,done};
}

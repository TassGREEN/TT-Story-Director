import { checkPlan, checkSteps, outlineContext } from './outline.js';

export function discussContext(plan) {
    if (!plan) return;
    const state=outlineContext(plan.steps,plan.done,plan.steps.length);
    for (const [i,step] of state.待执行目标.entries()) step.候选=plan.steps[i+plan.done].message;
    if (plan.done===plan.steps.length) state.说明='当前计划已完成。不要自动安排下一事件；作者明确要求重新编排时才从第 1 轮开始。';
    return state;
}

function field(value,fallback,max) {
    if (value==null) return fallback;
    if (typeof value!=='string' || value.length>max) throw Error('导演返回的设定格式有误。原计划未变。');
    return value.trim();
}

export function brief(opts,rounds) {
    const {actor,arc='',direction,requirements}=opts;
    return {actor,arc,direction,requirements,rounds:rounds??null};
}

export function pendingContext(offer) {
    if (!offer) return;
    const {actor,arc,direction,requirements,rounds}=offer.spec;
    return {代写人:actor,长线剧情:arc||'',当前事件:direction,要求:requirements,本事件总轮数:rounds,计划:discussContext(offer.plan)};
}

function edits(rows,base,spec) {
    if (!base || !Array.isArray(rows) || !rows.length)
        throw Error('没有可以局部修改的候选，请让导演先生成逐轮计划。');
    checkPlan(base,spec);
    const steps=base.steps.slice(), seen=new Set();
    for (const row of rows) {
        const n=row?.round;
        if (!Number.isInteger(n) || n<=base.done || n>steps.length || seen.has(n))
            throw Error('只能调整未发轮次，且不能重复指定同一轮。原计划未变。');
        seen.add(n);
        steps[n-1]=checkSteps([row],n,n)[0];
    }
    return {...base,steps};
}

export async function propose(answer,active,plan,pending,generate) {
    const {action}=answer;
    if (action==='chat') return null;
    if (plan?.pending) throw Error('上次发送结果待人工确认，请先在「编排与代写」处理该轮。');
    // Pending v1 proposals have no arc. The active long-term direction wins
    // over missing fields, including for a later one-round edit.
    const base=pending?.spec?brief({...active,...pending.spec},pending.spec.rounds):active;
    let spec=base, next=null;
    if (action==='edit') {
        next=edits(answer.steps,pending?.plan??plan,base);
    } else {
        spec={
            actor:field(answer.actor,base.actor,80),
            arc:field(answer.arc,base.arc??'',10000),
            direction:field(answer.outline,base.direction,10000),
            requirements:field(answer.requirements,base.requirements,10000),
            rounds:answer.rounds??base.rounds,
        };
        if (!spec.actor) throw Error('代写人不能为空。');
        if (!spec.arc && base.arc) throw Error('导演不能清空长线剧情。若确实要清空，请手动编辑。');
        if (!spec.direction && base.direction) throw Error('导演不能清空当前事件，请手动编辑或新建事件。');
        if (spec.rounds!==null && (!Number.isInteger(spec.rounds) || spec.rounds<1 || spec.rounds>50))
            throw Error('导演给出的总轮数不是 1–50 的整数。原计划未变。');
        if (action==='plan') {
            if (!spec.rounds || !Array.isArray(answer.steps) || !answer.steps.length)
                throw Error('导演没有给出完整的轮数和候选。未追加请求，原计划未变。');
            next=await generate(spec,answer.steps);
        } else if (action!=='brief') {
            throw Error('不支持的导演操作。');
        }
    }
    const changed=[];
    next?.steps.forEach((row,index)=>{
        if (index<next.done) return;
        const before=plan?.steps[index];
        if (!before || before.sent || before.goal!==row.goal || before.message!==row.message) changed.push(index+1);
    });
    if (JSON.stringify(active)===JSON.stringify(spec) && !changed.length &&
        (!next || next.steps.length===plan?.steps.length)) return null;
    return {action,spec,plan:next,changed};
}

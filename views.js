import { defaults, readPreset, sections } from './director-preset.js';

function node(tag,label='') {
    const item=document.createElement(tag);
    item.textContent=label;
    return item;
}

export function presetEditor(el,saved,save,info) {
    const rules=readPreset(saved);
    const name=()=>{
        el.ruleName.textContent=Object.keys(defaults).some(key=>rules[key]?.trim()!==defaults[key])
            ? '长线导演 · 自定义' : '长线导演';
    };
    for (const [key,label] of Object.entries(sections)) {
        const option=node('option',label);
        option.value=key;
        el.rulePart.append(option);
    }
    el.rulePart.value='general';
    const show=()=>{el.ruleText.value=rules[el.rulePart.value];name();};
    el.rulePart.onchange=show;
    el.ruleText.oninput=()=>{rules[el.rulePart.value]=el.ruleText.value;name();};
    el.restoreRule.onclick=()=>{
        rules[el.rulePart.value]=defaults[el.rulePart.value];
        show();
        info('本段已恢复，点「保存导演预设」可保留到下次。');
    };
    const persist=()=>{
        const active=readPreset(rules);
        save('rules',Object.fromEntries(Object.entries(active).filter(([k,v])=>v!==defaults[k])),true);
        Object.assign(rules,active);
        show();
    };
    el.saveRules.onclick=()=>{
        try { persist();info('导演预设已保存。'); }
        catch(e) { info(e.message,true); }
    };
    show();
    return {current:()=>readPreset(rules),persist};
}

export function renderSteps(board,plan,edit,locked) {
    board.replaceChildren();
    board.hidden=!plan;
    if (!plan) return;
    const {done,steps}=plan;
    const past=node('details');
    past.className='yd-past';
    past.append(node('summary','已完成 '+done+' 轮 · 查看实发记录'));
    if (done) board.append(past);
    for (const [i,step] of steps.entries()) {
        const card=node('details'), title=node('summary');
        card.className='yd-card';
        const goal=node('span',step.goal);
        title.append(node('b','第 '+(i+1)+' 轮'),goal);
        card.append(title);
        if (i<done) {
            card.append(node('small','实际发送'),node('p',step.sent),node('small','角色回应节选'),node('p',step.reply));
            past.append(card);
            continue;
        }
        card.open=i===done;
        if (card.open) card.classList.add('yd-next');
        for (const [field,label,max] of [['goal','推进目标',300],['message','候选消息 · 发送前会按正文调整',800]]) {
            const wrapper=node('label',label);
            const input=node('textarea');
            input.rows=field==='goal'?2:3;
            input.value=step[field];
            input.maxLength=max;
            input.disabled=locked;
            input.setAttribute('aria-label','第 '+(i+1)+' 轮'+label);
            input.oninput=()=>{
                step[field]=input.value;
                if (field==='goal') goal.textContent=input.value;
                edit();
            };
            wrapper.append(input);
            card.append(wrapper);
        }
        board.append(card);
    }
}

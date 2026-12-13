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

export function renderSteps(board,plan,edit,locked,remove) {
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
            card.append(node('small',step.manual?'人工确认 · 实发记录':'实际发送'),node('p',step.sent||(step.manual?'（未自动匹配到实发消息。）':'')),node('small','角色回应节选'),node('p',step.reply));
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
        if (plan.pending && i===done) {
            card.append(node('small','本轮待人工确认，请使用上方恢复操作。'));
        } else if (remove) {
            const action=node('button','删除第 '+(i+1)+' 轮');
            action.type='button';action.className='yd-delete-round';action.dataset.work='';
            action.disabled=locked;action.onclick=()=>remove(i);
            card.append(action);
        }
        board.append(card);
    }
}

export function showSummary(body,spec,plan,comparison=null) {
    body.replaceChildren();
    const previous=comparison?.active;
    const detail=(key,label,placeholder)=>{
        const value=spec[key], before=previous?.[key];
        if (!value && !before && !placeholder) return;
        const changed=previous && value!==before;
        const section=node('div');
        section.className='yd-brief';
        section.append(node('small',label+(changed && before?' · 有修改':'')));
        if (changed && before) section.append(node('del',String(before)));
        section.append(node('p',String(value||placeholder||'已清空')));
        body.append(section);
    };
    detail('arc','长线剧情 · 本聊天所有事件共用');
    detail('direction','当前事件','待商量');
    detail('rounds','本事件轮数','待商量');
    detail('actor','代写人');
    detail('requirements','本事件要求');
    if (!plan) return;
    const changed=comparison?.offer.changed;
    const onlyEdits=comparison?.offer.action==='edit' && comparison?.previous;
    const steps=plan.steps;
    let first=true;
    for (let i=plan.done;i<steps.length;i++) {
        const updated=changed?.includes(i+1);
        if (onlyEdits && !updated) continue;
        const prior=comparison?.previous?.steps[i];
        const row=steps[i];
        const card=node('details'), label=node('summary');
        card.className='yd-card';
        label.append(node('b','第 '+(i+1)+' 轮'+(updated && prior && !prior.sent?' · 修改':'')),node('span',row.goal));
        card.append(label);
        if (updated && prior && !prior.sent) {
            if (prior.goal!==row.goal) card.append(node('del','原目标：'+prior.goal));
            if (prior.message!==row.message) card.append(node('del',prior.message));
        }
        card.append(node('p',row.message));
        card.open=first || Boolean(onlyEdits);
        first=false;
        body.append(card);
    }
}

export function showOffer(el,offer,active,previous) {
    const plan=offer.plan;
    const edited=offer.action==='edit' && previous;
    el.offerTitle.textContent=edited?'采用这次修改？':plan?'采用这份逐轮计划？':'采用这些设定？';
    el.offerInfo.textContent=edited?'修改第 '+offer.changed.join('、')+' 轮，其他轮次保持不变。'
        :plan && previous && previous.done===previous.steps.length?'采用将替换本事件已完成的计划。想保留它，请先「不采用」再点「新事件」。'
        :plan?'共 '+plan.steps.length+' 轮 · '+(plan.done?'保留已完成的 '+plan.done+' 轮':'展开各轮查看候选')
        :previous?'仅更新设定，原候选不会自动重排。':'只确认设定，之后可直接对导演说“按这个排”。';
    el.offerCost.textContent='已请求模型 '+offer.calls+' 次 · 采用不再调用，也不发送消息';
    showSummary(el.offerBody,offer.spec,plan,{active,previous,offer});
    if (!el.proposal.open) el.proposal.showModal();
    el.offerBody.scrollTop=0;
}

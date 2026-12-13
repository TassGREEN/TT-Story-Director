import {btn,div,el,flag,hint,spread} from './elements.js';
import {ConnectionError} from './connection-route.js';
import {directorStatus} from './director-dock.js';
import {apiDock} from './native-api.js';

function native(ui,selector,panel,label,symbol) {
    return btn(label,()=>{
        const toggle=document.querySelector(selector+' .drawer-toggle');
        if(!toggle) return ui.toast('找不到对应的酒馆设置入口，请检查酒馆版本和扩展开关。',true);
        ui.hide();
        if(!document.querySelector(panel+'.openDrawer')) toggle.click();
    },{symbol});
}

export async function connectionPanel({connections,context},ui,profile) {
    const card=div('stack connection-panel');
    card.dataset.ttSensitive='true';
    const select=el('select');
    select.setAttribute('aria-label','酒馆模型目标');
    const state=div('stack-tight');
    state.setAttribute('role','status');
    const refresh=btn('刷新目标',()=>update(),{symbol:'refresh'});
    const save=btn('应用模型目标',change,{cls:'primary'});
    const slot=el('slot');
    const notice=hint('当前未找到酒馆原生 API 面板。请等酒馆加载完毕后重新展开此区。');
    notice.hidden=true;
    const dock=apiDock(slot,notice,ui.hide);
    const assistant=profile?null:native(ui,'#advanced-formatting-button','#AdvancedFormatting','打开原生助手','chat');
    const bundled=directorStatus().source==='builtin';
    const scope=bundled?'砚台助手与内置故事导演共用此连接。':'当前借用独立版导演。只有内置故事导演会跟随助手。';
    const chosen=hint('');
    card.append(spread(el('h4','','助手模型'),flag(bundled?'导演共用':'仅助手')),state,
        div('stack-tight',el('label','stack-tight','酒馆模型目标',select),chosen),
        spread(refresh,save),
        spread(hint(scope+'这里切换目标不改变角色主聊天。'),assistant),
        div('stack-tight native-heading',el('h4','','酒馆原生 API 设置'),
            hint('下面直接修改酒馆的连接方案、服务商、地址、密钥和模型，会影响主聊天。保存为模型目标后，在上方选择并应用给助手。')),
        notice,div('native-slot',slot));
    let view,locked=false,again=false,detach;
    const index=()=>select.value===''?-1:Number(select.value);
    function sync() {
        const item=view?.choices[index()];
        save.disabled=locked || !view?.canApply || !item || item.disabled || (view.aligned && index()===view.selected);
        refresh.disabled=locked;
        select.disabled=locked || !view?.canApply || !view.choices.some(entry=>!entry.disabled);
        chosen.textContent=item && index()!==view.selected?'待应用：'+item.label:'';
    }
    select.onchange=sync;
    async function update(current) {
        locked=true;
        sync();
        try {
            view=await connections.view(current);
            const options=view.choices.map((item,i)=>{
                const node=el('option','',item.label+(item.disabled?'（请在酒馆核对）':''));
                node.disabled=item.disabled;
                node.value=String(i);
                return node;
            });
            const placeholder=el('option','',!view.hasCatalog?'无法读取模型目标':
                options.length?'请选择聊天补全模型目标':'酒馆还没有聊天补全模型目标');
            placeholder.value='';
            select.replaceChildren(placeholder,...options);
            select.value=view.selected<0?'':String(view.selected);
            state.replaceChildren(
                el('strong','',view.label?'助手当前使用：'+view.label:'尚未配置助手模型'),
                ...(view.issue?[hint(view.issue)]:[]),
                ...(view.choices.length && !view.choices.some(item=>!item.disabled)
                    ?[hint('没有可用的目标，请在下方检查模型、密钥引用和代理设置。')]:[]),
                ...(view.modelChanged?[hint('目标的模型 ID 已修改，助手仍使用之前保存的模型。重新选择并应用即可同步。')]:[]));
        } catch {
            view=null;
            select.replaceChildren();
            state.replaceChildren(hint('未能读取助手连接。请在原生助手确认配置，再刷新目标。'));
        } finally {unlock();}
    }
    function unlock() {
        locked=false;
        sync();
        if(again && detach) {
            again=false;
            void update();
        }
    }
    async function change() {
        if(save.disabled || locked) return;
        const selected=index();
        let readback=false,saved;
        locked=true;
        sync();
        try {
            const yes=await ui.modal.ask({title:'应用这个模型目标？',yes:'确认应用',body:div('stack',
                el('p','detail',view.choices[selected].label),
                hint('将用于所有原生助手会话'+(bundled?'和内置故事导演':'')+'的后续请求。不切换角色主聊天，不修改预设和工具权限。'),
                bundled?hint('导演会把讨论及本次需要的剧情材料发给该模型，不会写入助手对话。'):null)});
            if(!yes || !card.isConnected) return;
            again=false;
            readback=true;
            saved=await view.apply(selected);
            ui.saved(saved);
            ui.toast('已更新助手连接'+(bundled?'，内置导演同步跟随':''));
        } catch(error) {
            ui.toast(error instanceof ConnectionError?error.message:'连接未确认，请刷新核对。',true);
        } finally {
            if(readback) await update(saved);
            else unlock();
        }
    }
    card.activate=()=>{
        if(detach) return;
        dock.mount();
        const {eventSource:bus,eventTypes}=context?.()??{};
        const events=['MODEL_TARGET_CREATED','MODEL_TARGET_UPDATED','MODEL_TARGET_DELETED'].map(k=>eventTypes?.[k]).filter(Boolean);
        const refreshTargets=()=>{
            if(locked) again=true;
            else void update();
        };
        detach=()=>{
            dock.release();
            for(const event of events) (bus?.removeListener??bus?.off)?.call(bus,event,refreshTargets);
        };
        for(const event of events) bus?.on?.(event,refreshTargets);
    };
    card.pending=()=>locked || Boolean(view && index()>=0 && index()!==view.selected);
    card.release=()=>{detach?.();detach=null;};
    await update(profile);
    return card;
}

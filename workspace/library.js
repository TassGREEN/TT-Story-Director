import { isAvatar, isLabel } from './tools.js';
import { commit, pinContext, requireState, same, single, unique } from './common.js';
import { emptyComposer } from '../bridge/chat.js';

const favorite=card=>[true,'true'].includes(card.fav ?? card.data?.extensions?.fav);
const selected=(ctx,index)=>single(ctx) && String(ctx.characterId)===String(index);
function* cards(ctx) {
    requireState(Array.isArray(ctx.characters));
    for(const [index,card] of ctx.characters.entries())
        if(isAvatar(card?.avatar) && isLabel(card.name)) yield [index,card];
}
export function characterCounts(ctx) {
    let characters=0,favorites=0;
    for(const [,card] of cards(ctx)) {
        characters++;
        if(favorite(card)) favorites++;
    }
    return {characters,favorites};
}
export function* characters(ctx) {
    const tags=new Map();
    for(const tag of ctx.tags??[]) if(isLabel(tag?.name,48)) tags.set(String(tag.id),tag.name);
    for(const [index,card] of cards(ctx)) {
        const avatar=card.avatar;
        const ids=Object.hasOwn(ctx.tagMap??{},avatar)?ctx.tagMap[avatar]:null;
        const labels=Array.isArray(ids)?ids.map(id=>tags.get(String(id))).filter(Boolean):[];
        yield {name:card.name,avatar,current:selected(ctx,index),favorite:favorite(card),tags:labels};
    }
}

function findCharacter(ctx,avatar) {
    requireState(Array.isArray(ctx.characters) && typeof ctx.selectCharacterById==='function');
    unique(ctx.characters.map(card=>card?.avatar),avatar);
    const index=ctx.characters.findIndex(card=>card?.avatar===avatar);
    const card=ctx.characters[index];
    requireState(isLabel(card.name),'target');
    return {index,name:card.name,current:selected(ctx,index),chat:card.chat};
}

export function openCharacter({host,context,review},{avatar}) {
    const current=pinContext(context);
    const before=findCharacter(context(),avatar);
    const input=emptyComposer();
    requireState(!host?.isChatSaving,'busy');
    function recheck() {
        current();
        const ctx=context();
        requireState(!host?.isChatSaving && emptyComposer()===input && same(findCharacter(ctx,avatar),before),'stale');
        return ctx;
    }
    return review({
        title:'打开「'+before.name+'」的单聊？',confirmLabel:'打开角色',
        detail:'头像文件：'+JSON.stringify(avatar)+'。TT 将打开该角色的存档，没有存档时可能新建。切卡可能触发预设、主题和插件联动。工作台不发送消息。',
    },async check=>{
        let ctx=recheck();
        if(!before.current) {
            // TT may still have a debounced edit from the chat being left.
            const pending=host?.flushDebouncedChatSave?.();
            if(pending) {
                requireState(await pending!==false,'busy');
                await check();
                ctx=recheck();
            }
            await commit(()=>ctx.selectCharacterById(before.index,{switchMenu:false}),()=>{
                const after=context();
                return single(after) && after.characters?.[after.characterId]?.avatar===avatar &&
                    Boolean(after.getCurrentChatId?.() ?? after.chatId);
            });
        }
        return {avatar,opened:true,changed:!before.current};
    });
}

function presetSource(ctx) {
    // The active host manager knows how to resolve keyed and numeric APIs.
    // Never read preset contents or the director / Session profile here.
    const manager=ctx.getPresetManager?.();
    const names=manager?.getAllPresets?.();
    const current=manager?.getSelectedPresetName?.();
    requireState(Array.isArray(names) && typeof current==='string');
    return {manager,names:names.filter(n=>isLabel(n)),current};
}
export function presets(ctx) {
    const {names,current}=presetSource(ctx);
    return names.map(name=>({name,current:current===name}));
}
function presetTarget(ctx,name) {
    const {manager,names,current}=presetSource(ctx);
    unique(names,name);
    requireState(typeof manager.findPreset==='function' && typeof manager.selectPreset==='function' &&
        typeof manager.getSelectedPreset==='function');
    const value=manager.findPreset(name);
    requireState(isLabel(value) && (!current || isLabel(current)),'target');
    const picker=manager.select?.[0];
    if(picker?.options) {
        const targets=Array.from(picker.options).filter(option=>option.value===value);
        requireState(!picker.disabled && targets.length===1 && !targets[0].disabled && targets[0].text===name,'locked');
    }
    return {manager,value,current,selected:manager.getSelectedPreset(),
        bind:ctx.mainApi==='openai' && ctx.chatCompletionSettings?.bind_preset_to_connection===true};
}
export function selectPreset({host,context,review},{name}) {
    requireState(typeof host?.saveSettings==='function');
    const current=pinContext(context);
    const before=presetTarget(context(),name);
    return review({
        title:'切换主聊天预设？',confirmLabel:'应用预设',
        detail:JSON.stringify(before.current)+' → '+JSON.stringify(name)+
            '\n按酒馆原生方式应用并保存，可能覆盖未保存的参数、触发绑定的连接、模型或插件。不会修改助手配置或导演独立预设。',
    },async()=>{
        current();
        const next=presetTarget(context(),name);
        requireState(next.manager===before.manager && next.value===before.value &&
            next.current===before.current && next.selected===before.selected && next.bind===before.bind,'stale');
        const changed=next.current!==name || next.selected!==next.value;
        if(changed) await commit(()=>next.manager.selectPreset(next.value),()=>{
            const ctx=context(),after=ctx.getPresetManager?.();
            const applied=ctx.mainApi==='openai'?ctx.chatCompletionSettings?.preset_settings_openai:undefined;
            return after===next.manager && after.getSelectedPresetName()===name && after.getSelectedPreset()===next.value &&
                (applied===undefined || applied===name);
        },host);
        return {name,changed};
    });
}

function worldSource(world) {
    const names=world?.world_names,global=world?.selected_world_info;
    requireState(Array.isArray(names) && Array.isArray(global));
    return {names,global};
}
export function worldbookCounts(world) {
    const {names,global}=worldSource(world);
    const selected=new Set(global);
    let worldbooks=0,globalWorldbooks=0;
    for(const name of names) if(isLabel(name)) {
        worldbooks++;
        if(selected.has(name)) globalWorldbooks++;
    }
    return {worldbooks,globalWorldbooks};
}
export function* worldbooks(ctx,world) {
    const {names,global}=worldSource(world);
    const selected=new Set(global);
    const card=single(ctx)?ctx.characters?.[ctx.characterId]:null;
    const key=card?.avatar?.replace(/\.[^/.]+$/,'');
    const lore=world.world_info?.charLore;
    const extra=key && Array.isArray(lore)?lore.find(x=>x?.name===key)?.extraBooks:null;
    const auxiliary=new Set(Array.isArray(extra)?extra:[]);
    for(const name of names) {
        if(!isLabel(name)) continue;
        const sources=[];
        if(selected.has(name)) sources.push('global');
        if(name===card?.data?.extensions?.world) sources.push('character');
        if(auxiliary.has(name)) sources.push('auxiliary');
        if(name===ctx.chatMetadata?.world_info) sources.push('chat');
        if(name===ctx.powerUserSettings?.persona_description_lorebook) sources.push('persona');
        yield {name,global:selected.has(name),sources};
    }
}

// TT's /world command splits on commas, is case insensitive and can clear
// everything on empty input. Instead use the native multi-select's exact option.
function selectedNames(select,names) {
    // Match TT's own reader. A disabled option or a stale multi-select must
    // never turn an edit of one book into a bulk unmount on change.
    const jq=globalThis.jQuery || globalThis.$;
    requireState(typeof jq==='function','locked');
    const indices=jq(select).val();
    requireState(Array.isArray(indices),'locked');
    return indices.map(i=>names[Number(i)]);
}
function worldTarget(world,name) {
    const {names,global}=worldSource(world);
    unique(names,name);
    const select=globalThis.document?.getElementById('world_info');
    requireState(select?.multiple && !select.disabled && typeof world.flushPendingWorldInfoSettings==='function','locked');
    const options=Array.from(select.options).filter(option=>option.value!=='');
    requireState(options.length===names.length && new Set(names).size===names.length,'locked');
    const mounted=[];
    let target;
    for(const item of options) {
        const index=Number(item.value);
        requireState(Number.isSafeInteger(index) && String(index)===item.value && names[index]===item.textContent,'locked');
        if(item.selected) mounted.push(names[index]);
        if(names[index]===name) target=item;
    }
    requireState(target && !target.disabled && new Set(options.map(o=>o.value)).size===names.length &&
        same(mounted,global) && same(mounted,selectedNames(select,names)),'locked');
    return {select,target,mounted,names};
}

export function canSetWorldbook(world) {
    try {
        const name=worldSource(world).names.find(n=>isLabel(n));
        if(!name) return false;
        worldTarget(world,name);
        return true;
    } catch {return false;}
}

export function setWorldbook({host,context,review},world,{name,enabled}) {
    requireState(typeof host?.saveSettings==='function');
    const current=pinContext(context);
    const before=worldTarget(world,name);
    const action=enabled?'挂载':'卸下';
    return review({
        title:action+'全局世界书「'+name+'」？',confirmLabel:'确认'+action,
        detail:'影响所有聊天及其后续提示词。只改全局挂载，不改角色、聊天、人设绑定，不删除书或修改条目。单独绑定的书仍可能生效。',
    },async()=>{
        current();
        const next=worldTarget(world,name);
        requireState(next.select===before.select && next.target===before.target && same(next.mounted,before.mounted),'stale');
        const changed=next.target.selected!==enabled;
        if(changed) {
            const expected=new Set(next.mounted);
            if(enabled) expected.add(name); else expected.delete(name);
            const matches=names=>names.length===expected.size && new Set(names).size===expected.size &&
                names.every(n=>expected.has(n));
            next.target.selected=enabled;
            try {
                requireState(matches(selectedNames(next.select,next.names)),'locked');
            } catch(error) {
                // No event was dispatched yet; undo only the uncommitted option flip.
                next.target.selected=!enabled;
                throw error;
            }
            await commit(()=>{
                next.select.dispatchEvent(new Event('change',{bubbles:true}));
                requireState(world.flushPendingWorldInfoSettings()===true,'unknown');
            },()=>{
                const after=worldTarget(world,name);
                return matches(after.mounted) && same(world.world_info?.globalSelect,after.mounted);
            },host);
        }
        return {name,global:enabled,changed};
    });
}

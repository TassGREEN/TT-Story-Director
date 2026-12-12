import { validateMessage } from './prompt.js';

export function chatKey(ctx) {
    const id = ctx.getCurrentChatId?.() || ctx.chatId;
    const owner = ctx.characters?.[ctx.characterId]?.avatar;
    return ctx.groupId || !owner || !id ? '' : JSON.stringify([owner,id]);
}

const same = (a,b) => a.key === b.key && a.count === b.count &&
    a.last === b.last && a.person === b.person && a.tail === b.tail && a.swipe === b.swipe;

export function createReader(ctx, command) {
    return async function read(limit) {
        const context = ctx();
        const key = chatKey(context);
        if (!key) throw Error('请先打开一个角色单聊。');
        const state = await command({action:'read', limit});
        if (key !== JSON.stringify([state.owner, state.chat]) || key !== chatKey(ctx()))
            throw Error('聊天已切换。');
        const tail = state.messages.at(-1);
        return {...state, key, person:context.name1, swipe:context.chat.at(-1)?.swipe_id,
            tail:tail?.text ?? ''};
    };
}

function available(state) {
    if (state.busy) throw Error('酒馆正在生成，请等本轮结束。');
    if (state.attached || state.draftLength !== 0) throw Error('主输入框有内容或附件，请先处理。');
    if (state.last === 'user') throw Error('最后一条是玩家消息，请先等角色回复，避免连发。');
    if (state.last === 'assistant' && (!state.tail || /^\s*\[?(?:API\s*(?:错误|error)|请求失败|生成失败|error:)/i.test(state.tail)))
        throw Error('末条正文不完整，请先检查酒馆回复。');
}

export function previewKey(state) {
    return JSON.stringify([state.key,state.count,state.swipe,state.person,state.tail]);
}

export async function nextLine(host, options, signal) {
    const before = await host.read(options.depth);
    signal.throwIfAborted();
    if (before.key !== options.key) throw Error('已离开原聊天。');
    if (!before.count && !options.direction.trim()) throw Error('空白聊天请先填写一段开场方向。');
    if (before.busy) throw Error('酒馆还在生成，请等回复完成。');
    const text = await host.write(before.messages,signal,0);
    signal.throwIfAborted();
    const after = await host.read(options.depth);
    if (!same(before,after)) throw Error('正文或角色已经变化，请重新预览。');
    return {text:validateMessage(text), anchor:previewKey(before)};
}

// One active run per window. No timers can schedule a send independently of this promise.
export async function play(host, options, signal, change) {
    if (!Number.isInteger(options.rounds) || options.rounds<1 || options.rounds>50)
        throw Error('轮数请填 1 到 50 的整数。');
    const seen = new Set();
    let previous = null;
    for (let i = 0; i < options.rounds; i++) {
        signal.throwIfAborted();
        let state = await host.read(options.depth);
        signal.throwIfAborted();
        if (state.key !== options.key || (previous && !same(state,previous))) throw Error('聊天或最新正文已变化，自动发送已暂停。');
        available(state);
        const first = i === 0 && options.draft?.trim();
        if (first && options.anchor && options.anchor !== previewKey(state)) throw Error('预览后聊天有变化，请重新生成或手动调整草稿。');
        change({phase:'writing',done:i});
        const text = validateMessage(first ? options.draft : await host.write(state.messages,signal,i));
        signal.throwIfAborted();
        const current = await host.read(options.depth);
        if (!same(state,current)) throw Error('等待导演时聊天已变动，未发送。');
        available(current);
        const canonical = text.replace(/\s/g,'');
        if (seen.has(canonical) || current.messages.some(m=>m.role==='user' && m.text.replace(/\s/g,'')===canonical))
            throw Error('导演重复了刚才的内容，未重复发送。');
        change({phase:'sending',done:i,line:text,count:current.count});
        signal.throwIfAborted();
        const result = await host.send(text,current.at);
        if (result.posted) change({phase:'posted',done:i,line:text});
        if (!result.posted || !result.completed) throw Error((result.reason || '未核实本轮结果')+'，请查看主聊天。不会重发。');
        if (result.count !== state.count+2 || result.owner !== state.owner || result.chat !== state.chat)
            throw Error('这轮出现其他新楼层或切了聊天，已停止。');
        seen.add(canonical);
        change({phase:'received',done:i+1,line:text,reply:result.reply.text});
        if (signal.aborted || i+1===options.rounds) return;
        previous = await host.read(options.depth);
        if (previous.key !== options.key || previous.count !== result.count || previous.last !== 'assistant' ||
            previous.person !== state.person || previous.tail !== result.reply.text)
            throw Error('本轮完成后正文有改动，请确认后继续。');
        await host.between(signal);
    }
}

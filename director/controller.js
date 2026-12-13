import { cleanMessage, checkText, ticketId } from './story.js';

export function createController(host) {
    let snapshot;
    let sending = false;
    const refresh = () => { snapshot = null; };
    const types = host.types;
    for (const key of ['CHAT_CHANGED','CHAT_LOADED','MESSAGE_SENT','MESSAGE_RECEIVED',
        'MESSAGE_EDITED','MESSAGE_SWIPED','MESSAGE_DELETED','GENERATION_STARTED']) {
        if (types[key]) host.listen(types[key], refresh);
    }

    function inspect() {
        const ctx = host.context();
        const messages = ctx.chat;
        const chat = ctx.getCurrentChatId?.() || ctx.chatId || '';
        const owner = ctx.groupId ? 'group:' + ctx.groupId : ctx.characters?.[ctx.characterId]?.avatar || '';
        const count = messages.length;
        const draft = host.input()?.value;
        const tail = messages.at(-1);
        // A one-session compare-and-swap guard, invalidated by a change of chat, tail or draft.
        const fingerprint = JSON.stringify([owner, chat, count, tail?.is_user, tail?.mes, tail?.swipe_id, draft]);
        if (!snapshot || snapshot.fingerprint !== fingerprint || snapshot.messages !== messages)
            snapshot = { fingerprint, messages, at: ticketId() };
        return {
            chat, owner, count, at: snapshot.at, draftLength: draft?.length ?? null,
            busy: sending || host.busy(), attached: host.attached(),
            last: !tail ? null : tail.is_system ? 'system' : tail.is_user ? 'user' : 'assistant',
        };
    }

    function writable(cmd) {
        const state = inspect();
        if (!state.chat || !state.owner || state.owner.startsWith('group:'))
            throw Error('请先在 TT 打开目标单聊。');
        if (!cmd.at || state.at !== cmd.at)
            throw Error('会话、末条消息或草稿已经变化。请重新读取；本次未写入。');
        if (state.busy || state.attached || !host.input() || host.blocked())
            throw Error('正在生成、编辑、等待弹窗或有附件，本次未写入。');
        return state;
    }

    async function run(cmd) {
        if (cmd.action === 'read') {
            const state = inspect();
            if (!state.chat || !state.owner) throw Error('请先打开目标聊天。');
            if (cmd.at && state.at !== cmd.at) throw Error('目标会话已变化，请重新确认。');
            const limit = cmd.limit ?? 2;
            if (!Number.isInteger(limit) || limit < 0 || limit > 12) throw Error('读取条数应为 0–12。');
            const messages = host.context().chat, rows = [];
            for (let i = messages.length - 1; i >= 0 && rows.length < limit; i--) {
                if (!messages[i].is_system) rows.unshift(cleanMessage(messages[i], i));
            }
            return { ...state, messages: rows };
        }
        if (cmd.action !== 'send') throw Error('不支持的操作。');
        const text = checkText(cmd.text);
        const start = writable(cmd);
        const input = host.input();
        if (input.value) throw Error('主输入框已有其他草稿，未发送。');
        const list = host.context().chat;
        if (cmd.action === 'send') {
            if (start.last === 'user') throw Error('上一条用户消息尚无回复；为避免重复，未发送。');
            const previous = list.findLast(m => m.is_user && !m.is_system);
            if (previous?.mes?.trim() === text) throw Error('与最近一条用户消息重复，未发送。');
        }
        if (input.value !== text) {
            input.value = text;
            host.notifyInput(input);
        }
        const after = inspect();
        if (start.chat !== after.chat || start.owner !== after.owner || start.count !== after.count ||
            list !== host.context().chat || input !== host.input() || input.value !== text)
            throw Error('目标或草稿发生变化，未触发发送。');
        writable({ at: after.at });
        let stopped = false, switched = false, received = false;
        const hooks = [
            [types.CHAT_CHANGED, () => { switched = true; }],
            [types.GENERATION_STOPPED, () => { stopped = true; }],
            [types.MESSAGE_RECEIVED, id => {
                if (!(Number(id) > start.count)) return;
                // TT also emits this event while handling an interrupted stream.
                const stream = host.context().streamingProcessor;
                if (stream?.isStopped || stream?.abortController?.signal?.aborted) stopped = true;
                received = true;
            }],
        ];
        for (const [type, fn] of hooks) host.events.on(type, fn);
        sending = true;
        refresh();
        let failed = false;
        try {
            await host.send();
            await host.idle();
        } catch {
            failed = true;
        } finally {
            for (const [type, fn] of hooks) (host.events.removeListener || host.events.off).call(host.events,type,fn);
            sending = false;
        }
        const end = inspect();
        if (switched || start.chat !== end.chat || start.owner !== end.owner || list !== host.context().chat)
            throw Error('发送期间切换了会话，结果未确认。请查看原会话，不要直接重发。');
        const posted = list[start.count];
        const replies = list.slice(start.count + 1).filter(m => !m.is_system);
        if (!posted?.is_user || posted?.mes?.trim() !== text || replies.some(m => m.is_user))
            throw Error('无法核对本轮用户消息，未自动重试。请查看 TT 记录和草稿。');
        const reply = replies.at(-1);
        let problem = stopped ? '已停止' : failed ? '生成报错' : end.busy ? '仍在生成' :
            !received || !reply?.mes?.trim() ? '无完整新回复' : '';
        if (!problem && /^\s*\[?(?:API\s*(?:error|错误)|请求失败|生成失败|error\s*[:：])/i.test(reply.mes))
            problem = '服务返回错误';
        if (problem) return { ...end, posted: true, completed: false, reason: problem };
        const message = cleanMessage(reply, list.lastIndexOf(reply));
        if (!message.text) return { ...end, posted: true, completed: false, reason: '未提取到正文' };
        return { ...end, posted: true, completed: true, reply: message };
    }
    return run;
}

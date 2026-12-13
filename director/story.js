// Only process message.mes. Never copy .extra, prompt assembly, other swipes or credentials.
export function bodyOf(text) {
    let s = String(text ?? '').replace(/\r\n?/g, '\n');
    // Discard paired or interrupted reasoning blocks before looking for the main story.
    const privateTags = 'think|thinking|thought|thoughts|analysis|reasoning|cot|思考|思维链|内心思考|script|style';
    const removeBlocks = tags => {
        s = s.replace(new RegExp('<(' + tags + ')(?=[\\s>])[^>]*>[\\s\\S]*?(?:<\\/\\1\\s*>|$)', 'gi'), '');
    };
    removeBlocks(privateTags);
    s = s.replace(/^[\s\S]*?<\/(?:think|thinking|analysis|reasoning|思维链)\s*>/i, '');
    const game = [...s.matchAll(/<game\b[^>]*>([\s\S]*?)<\/game\s*>/gi)];
    if (game.length) s = game.map(m => m[1]).join('\n\n');
    removeBlocks('report_nya~?|bbs_start|bbs_end|bbi_image');
    // Drop hidden details before looking for a story tag: their headings are themselves <summary>.
    for (let i = 0; i < 12 && /<details\b/i.test(s); i++) {
        const next = s.replace(/<details\b[^>]*>((?:(?!<details\b)[\s\S])*?)<\/details\s*>/gi, (_, inside) => {
            const label = inside.match(/<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i)?.[1];
            if (label && /思[考维路]|推理|状态|选项|摘要|总结|变量|回顾|小猫之神的留言|analysis|think|reason|status|choices|options|summary|cot\b/i.test(label))
                return '';
            return inside.replace(/<summary\b[^>]*>[\s\S]*?<\/summary\s*>/i, '');
        });
        if (next === s) break;
        s = next;
    }
    s = s.replace(/<details\b[\s\S]*$/i, '');
    removeBlocks('options|choices|status|statusbar|status_bar|summary|updatevariable|variableupdate|选项|状态栏|摘要|小结|变量更新');
    const story = [...s.matchAll(/<(正文|content|story|maintext|main_text|mainbody|narrative|story_content)(?=[\s>])[^>]*>([\s\S]*?)<\/\1\s*>/gi)];
    if (story.length) s = story.map(m => m[2]).join('\n\n');
    return s.replace(/<!--[\s\S]*?-->/g, '').replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|section)>/gi, '\n')
        .replace(/<\/?[a-z][^>]*>/gi, '').replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&')
        .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
}

export function cleanMessage(m, floor) {
    return { floor, role: m.is_user ? 'user' : 'assistant', name: String(m.name ?? ''),
        text: m.is_user ? String(m.mes ?? '') : bodyOf(m.mes) };
}

export function checkText(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 32768)
        throw Error('请输入 1 至 32768 个字符的普通文本。');
    if (/^\s*\//.test(text) || /{{|<%|\0/.test(text))
        throw Error('仅接受普通聊天文本，不执行斜杠命令、宏或模板代码。');
    return text.replace(/\r\n?/g, '\n').trim();
}

export function ticketId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

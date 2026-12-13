// The public v1 history query is synchronous and read-only. Resolve the optional
// extension on demand: it may register after the director, or refresh its data.
export const HISTORY_LIMITS=[12000,30000,60000,120000,200000];

export function normalizeHistorySettings(value) {
    return {
        enabled:value?.enabled===true,
        limit:HISTORY_LIMITS.includes(value?.limit)?value.limit:30000,
    };
}

export function historySummary(result) {
    const coverage=result.missing?'有 '+result.missing+' 条角色回复缺少摘要'
        :result.count?'未发现摘要缺口':'暂无早期摘要';
    return '早期摘要 '+result.count+' 条 · '+result.chars+' 字符 · 最近正文 '+result.recent+' 条；'+coverage+'。';
}

export function readBaiBai(provider,value,ctx,rows) {
    const settings=normalizeHistorySettings(value);
    if (!settings.enabled) return null;
    const id=ctx.getCurrentChatId?.() || ctx.chatId;
    if (!id || ctx.groupId || !Array.isArray(ctx.chat)) throw Error('请先打开要读取柏宝书的角色单聊。');
    const length=ctx.chat.length, name=ctx.name2?.trim() || null;
    // Rows exclude system and hidden messages, so length - depth is not a floor.
    const before=rows.length?rows[0].floor:length;
    if (!Number.isInteger(before) || before<0 || (rows.length && before>=length))
        throw Error('正文楼层已变化，请重新读取柏宝书。');
    const api=provider?.();
    if (!api) throw Error('未检测到柏宝书。请确认插件已加载，或关闭当前聊天的摘要读取。');
    if (api.apiVersion!==1 || typeof api.getHistory!=='function')
        throw Error('柏宝书接口不兼容，需要支持 getHistory 的 API v1。');
    let data;
    try { data=api.getHistory({before}); }
    catch { throw Error('读取柏宝书失败，请检查当前聊天的摘要，或关闭摘要读取后重试。'); }
    const chat=data?.chat;
    if (chat?.id!==id || chat.groupId!==null || chat.length!==length || chat.characterName!==name)
        throw Error('柏宝书与当前聊天不一致，未向导演发送。请重新打开目标单聊。');
    const missing=data.coverage?.missingAiFloors;
    const validFloor=floor=>Number.isInteger(floor) && floor>=0 && floor<before;
    if (data.apiVersion!==1 || data.before!==before || typeof data.text!=='string' ||
        !Array.isArray(data.nodes) || data.nodes.some(node=>!node || (node.floorEnd!==null && !validFloor(node.floorEnd))) ||
        Boolean(data.nodes.length)!==Boolean(data.text.trim()) || !Array.isArray(missing) ||
        !missing.every(validFloor) || data.coverage.complete!==(missing.length===0))
        throw Error('柏宝书返回的摘要范围或格式有误，未向导演发送。请检查插件版本。');
    // Do not retain the DTO, node metadata, or the duplicate relative-time text.
    const result={text:data.text,count:data.nodes.length,chars:data.text.length,recent:rows.length,missing:missing.length};
    if (result.chars>settings.limit)
        throw Error(historySummary(result)+'超过 '+settings.limit+' 字符上限，请提高上限或关闭摘要读取；未截断或发送。');
    return result;
}

// Use the host's private macro snapshot, never live substituteParams or preset switching.
export function inventory(ctx) {
    const manager = ctx.getPresetManager?.('openai');
    const names = manager?.getPresetList()?.preset_names ?? [];
    const active = manager?.getSelectedPresetName?.() || '';
    let profiles = [];
    try { profiles = ctx.ConnectionManagerRequestService?.getSupportedProfiles?.() ?? []; } catch { /* disabled */ }
    return { names: Array.isArray(names) ? [...names] : Object.keys(names), active,
        profiles: profiles.map(({ id, name }) => ({ id, name: name || id })) };
}

export function getPreset(ctx, id) {
    if (!id || id === 'none') return null;
    if (id === 'active') {
        if (!ctx.chatCompletionSettings || ctx.mainApi !== 'openai') throw Error('当前连接不是聊天补全，请改选具体的酒馆预设。');
        return ctx.chatCompletionSettings;
    }
    if (!id.startsWith('preset:')) throw Error('请重新选择预设。');
    const preset = ctx.getPresetManager?.('openai')?.getCompletionPresetByName(id.slice(7));
    if (!preset) throw Error('找不到该预设，请重新选择。');
    return preset;
}

function ordered(preset) {
    if (Array.isArray(preset.messages)) return preset.messages;
    const items = preset.prompts ?? [];
    const orders = preset.prompt_order ?? [];
    const order = orders.find(p => String(p.character_id) === '100001')?.order ??
        orders.find(p => p.order?.length)?.order ?? (orders[0]?.identifier ? orders : null);
    if (!order) return items.filter(p => p.enabled !== false);
    const map = new Map(items.map(p => [p.identifier, p]));
    return order.filter(p => p.enabled !== false).map(p => map.get(p.identifier)).filter(Boolean);
}

export function compilePreset(ctx, preset, rows, actor) {
    if (!preset) return { prefix: [], suffix: [], sample: {}, skipped: 0 };
    const parts = ordered(preset);
    const macro = ctx.macros;
    const snapshot = macro?.captureContext?.();
    const last = key => rows.findLast(row => row.role === key)?.text ?? '';
    if (snapshot) {
        snapshot.state.input = '';
        snapshot.names.user = actor;
        Object.assign(snapshot.chat, {
            lastMessage: rows.at(-1)?.text ?? '', lastUserMessage: last('user'), lastCharMessage: last('assistant'),
        });
    }
    const result = { prefix: [], suffix: [], sample: {}, skipped: 0 };
    let bucket = result.prefix;
    const fields = { charDescription:'description', charPersonality:'personality', scenario:'scenario', personaDescription:'persona' };
    for (const part of parts) {
        if (part.identifier === 'chatHistory') { bucket = result.suffix; continue; }
        const field = fields[part.identifier];
        if (part.marker && !field) continue;
        const raw = field ? snapshot?.character?.[field] : part.content;
        if (typeof raw !== 'string' || !raw.trim()) continue;
        if (/<%|<script\b/i.test(raw)) { result.skipped++; continue; }
        if (!snapshot && raw.includes('{{')) throw Error('此预设需要 TT 的隔离宏接口。');
        const content = (snapshot ? macro.evaluateWithContext(raw, snapshot) : raw).trim();
        if (!content) continue;
        const role = ['system','user','assistant'].includes(part.role) ? part.role : 'system';
        bucket.push({ role, content });
    }
    for (const [field,key] of [['temp_openai','temperature'],['top_p_openai','top_p'],
        ['freq_pen_openai','frequency_penalty'],['pres_pen_openai','presence_penalty']]) {
        const v = preset[field] ?? preset[key];
        if (typeof v === 'number' && Number.isFinite(v)) result.sample[key] = v;
    }
    return result;
}

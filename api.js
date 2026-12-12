import { getKey } from './vault.js';

export function baseUrl(value) {
    let url;
    try { url = new URL(value.trim()); } catch { throw Error('请填写完整的 API 地址。'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password)
        throw Error('地址仅填 HTTP(S) 服务根路径，请勿内嵌密钥或查询参数。');
    return url.href.replace(/\/(?:chat\/completions|models)\/?$/i,'').replace(/\/+$/, '');
}
async function custom(config) {
    const endpoint=baseUrl(config.url);
    const key = (config.key || '').trim() || (config.savedFor === endpoint ? await getKey(endpoint) : '');
    if (/[\r\n]/.test(key)) throw Error('密钥不能带换行。');
    // TT uses the explicit proxy credentials for Custom when custom_url is empty.
    // It must not forward the primary custom provider's stored key to a different host.
    return { chat_completion_source:'custom', custom_url:'', reverse_proxy:endpoint,
        proxy_password:key, custom_api_format:'openai_compat', custom_prompt_post_processing:'' };
}
function reason(error) {
    const label = [error?.message, error?.cause?.message, error?.status].join(' ');
    const code = label.match(/\b([45]\d\d)\b/)?.[1];
    if (/authoriz.*endpoint|endpoint.*grant|endpoint.*permission|端点.*授权/i.test(label))
        return '请先在 TT 确认该模型端点的授权。';
    if (code === '401' || code === '403') return 'API 拒绝访问，请核对密钥和模型权限。';
    if (code === '429') return 'API 限流或额度不足，稍后再试。';
    if (/timeout|超时/i.test(label)) return '导演 API 超时。';
    return '导演 API 请求失败' + (code ? '（HTTP ' + code + '）' : '') + '，请检查连接、模型或端点授权。';
}

export async function loadModels(ctx, config, signal, fetcher = globalThis.fetch) {
    const payload = await custom(config);
    try {
        const response = await fetcher('/api/backends/chat-completions/status', {
            method:'POST', headers:ctx.getRequestHeaders(), signal, cache:'no-store', body:JSON.stringify(payload),
        });
        if (!response.ok) throw Error(String(response.status));
        const data = await response.json();
        const list = [data?.data, data?.models, data, data?.data?.models].find(Array.isArray) ?? [];
        const ids = new Set(list.map(m=>typeof m==='string' ? m : m?.id ?? m?.name)
            .filter(id=>typeof id==='string').map(id=>id.trim())
            .filter(id=>id && id.length <= 300 && !/[\x00-\x1F\x7F]/.test(id)));
        if (ids.size) return [...ids].sort();
    } catch (e) {
        signal.throwIfAborted();
        throw Error(reason(e) + ' 也可手动输入模型名。');
    }
    throw Error('没有可选模型，请手动输入模型名。');
}

export async function complete(ctx, cfg, messages, sample, signal, buildParams) {
    const mode = cfg.mode;
    const max = cfg.tokens ?? 4096;
    const extras = cfg.defaults ? {} : sample;
    let payload;
    if (mode === 'custom') {
        if (!cfg.model?.trim()) throw Error('请先填写导演模型。');
        payload = { ...await custom(cfg), messages, model:cfg.model.trim(), stream:false, n:1, max_tokens:max, ...extras };
    } else if (mode === 'current') {
        if (ctx.mainApi !== 'openai') throw Error('当前连接不是聊天补全，请配置独立 API 或选择聊天补全连接。');
        const settings = {...ctx.chatCompletionSettings, openai_max_tokens:max, stream_openai:false,
            request_images:false, enable_web_search:false, n:1 };
        const profileKeys = {temperature:'temp_openai', top_p:'top_p_openai',
            frequency_penalty:'freq_pen_openai', presence_penalty:'pres_pen_openai'};
        for (const [k,v] of Object.entries(extras)) if (profileKeys[k]) settings[profileKeys[k]]=v;
        try {
            const opts = { allowToolCalls:false, macroContext:ctx.macros?.captureContext?.() };
            const result = await buildParams(settings, ctx.getChatCompletionModel(settings),'quiet',messages,opts);
            payload = result.generate_data;
            payload.stream = false;
            payload.n = 1;
        } catch { throw Error('无法读取当前连接，请检查主聊天模型配置。'); }
    } else if (!mode?.startsWith('profile:')) throw Error('请选择导演连接。');

    signal.throwIfAborted();
    let res;
    try {
        if (payload) res = await ctx.ChatCompletionService.sendRequest(payload, true, signal);
        else res = await ctx.ConnectionManagerRequestService.sendRequest(mode.slice(8),messages,max,
            { signal, stream:false, extractData:true, includePreset:false }, extras);
        signal.throwIfAborted();
    } catch (e) {
        signal.throwIfAborted();
        throw Error(reason(e));
    }
    if (typeof res?.content !== 'string' || !res.content.trim()) throw Error('导演没有返回文本。请核对模型及输出上限。');
    return res.content;
}

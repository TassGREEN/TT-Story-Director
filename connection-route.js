// TT 2.4 exposes LLM connection CRUD, not the Agent's apply_connection_to_payload.
// Mirror its routing fields for quiet requests only. TT validates the stored
// connection and resolves secret_id; never merge main-chat defaults or presets.
const sourceFields={
    opencode:['opencode_endpoint','opencode_api_format'],
    vertexai:['vertexai_auth_mode','vertexai_region','vertexai_express_project_id'],
    zai:['zai_endpoint'],siliconflow:['siliconflow_endpoint'],minimax:['minimax_endpoint'],
    moonshot:['moonshot_endpoint'],pollinations:['pollinations_endpoint'],workers_ai:['workers_ai_account_id'],
    nanogpt:['nanogpt_provider','nanogpt_payg_override'],
    aws_bedrock:['aws_bedrock_region','aws_bedrock_use_custom_template','aws_bedrock_custom_template',
        'aws_bedrock_custom_response_path','aws_bedrock_custom_stream_path'],
};
const boolFields=new Set(['nanogpt_payg_override','aws_bedrock_use_custom_template']);
const aliases=new Map([
    ['open-router','openrouter'],['gemini','makersuite'],['google','makersuite'],
    ['vertex-ai','vertexai'],['vertex ai','vertexai'],['moonshot ai','moonshot'],
    ['nano-gpt','nanogpt'],['nano gpt','nanogpt'],['silicon flow','siliconflow'],
    ['workers ai','workers_ai'],['workers-ai','workers_ai'],['cloudflare workers ai','workers_ai'],
    ['z.ai','zai'],['glm','zai'],['mini max','minimax'],['mini-max','minimax'],
    ['aws-bedrock','aws_bedrock'],['aws bedrock','aws_bedrock'],['bedrock','aws_bedrock'],
    ['x.ai','xai'],['grok','xai'],
]);
const sources=new Set([...Object.keys(sourceFields),'openai','openrouter','custom','claude','makersuite',
    'deepseek','cohere','groq','chutes','xai']);
const proxySources=new Set(['openai','claude','makersuite','vertexai','deepseek','moonshot','zai','xai']);
const formats=new Set(['openai_compat','openai_responses','claude_messages','gemini_interactions','gemini_generate_content']);
const hints={
    promptPostProcessing:'custom_prompt_post_processing',customIncludeHeaders:'custom_include_headers',
    customIncludeBody:'custom_include_body',customExcludeBody:'custom_exclude_body',
};
const sampleFields=['temperature','top_p','frequency_penalty','presence_penalty'];
const trim=value=>typeof value==='string'?value.trim():'';

export class ConnectionError extends Error {}
function requireField(valid) {
    if(!valid) throw new ConnectionError('模型目标配置不完整或不受支持，请在酒馆 API 设置中核对。');
}
function endpoint(value) {
    let url;
    try {url=new URL(trim(value));} catch { /* reject below without echoing the URL */ }
    requireField(url && ['https:','http:'].includes(url.protocol) && !url.username && !url.password);
    return trim(value);
}

function proxyPreset(proxies,name) {
    const matches=proxies?.filter(p=>p?.name===name);
    if(matches?.length!==1 || !trim(matches[0].url))
        throw new ConnectionError('酒馆代理预设缺失或重名，请检查 API 设置。');
    return matches[0];
}

export function connectionRoute(connection,binding,proxies) {
    requireField(connection?.kind==='tauritavern.llmConnection' && connection.schemaVersion===1 &&
        binding?.mode==='connectionRef' && trim(binding.modelId) && trim(binding.connectionRef) &&
        connection.id===binding.connectionRef);
    const raw=trim(connection.provider?.chatCompletionSource).toLowerCase();
    const source=aliases.get(raw)??raw;
    requireField(sources.has(source));
    const fields={chat_completion_source:source,model:trim(binding.modelId)};
    const format=trim(connection.provider?.customApiFormat).toLowerCase();
    if(format) {
        requireField(source==='custom' && formats.has(format));
        fields.custom_api_format=format;
    }
    if(source==='custom') fields.custom_url=endpoint(connection.endpoint?.baseUrl);
    else requireField(connection.endpoint?.baseUrl==null);
    const specific=connection.endpoint?.sourceSpecific??{};
    for(const key of Object.keys(specific).sort()) {
        const value=specific[key];
        requireField(sourceFields[source]?.includes(key) && (boolFields.has(key)?typeof value==='boolean':trim(value)));
        fields[key]=value;
    }
    const ref=connection.auth?.secretRef,proxy=connection.routing?.reverseProxy;
    if(ref) {
        requireField(trim(ref.key) && trim(ref.id));
        fields.secret_id=trim(ref.id);
    }
    let preset='';
    if(proxy) {
        preset=trim(proxy.preset);
        requireField(proxySources.has(source) && Boolean(preset)!==Boolean(trim(proxy.url)));
        fields.reverse_proxy=endpoint(preset?proxyPreset(proxies,preset).url:proxy.url);
    }
    // In particular a custom base URL without secret_id would use the active
    // main-chat credential. Never fall back to it, even on a malformed target.
    requireField(fields.secret_id || fields.reverse_proxy);
    const adapter=connection.adapterHints??{};
    for(const [hint,key] of Object.entries(hints)) {
        const value=trim(adapter[hint]);
        if(value) fields[key]=value;
    }
    if(trim(adapter.claudePromptCaching)==='enabled') fields.custom_claude_prompt_caching=true;
    if(trim(adapter.openaiResponsesMode)==='websocket') fields.custom_openai_responses_websocket=true;
    // Local equality key only. No proxy passwords in snapshots, logs, or UI.
    const key=JSON.stringify([connection.id,trim(ref?.key),preset,fields]);
    return {fields,preset,key};
}

function reason(error) {
    const label=[error?.message,error?.cause?.message,error?.status].join(' ');
    if(/authoriz.*endpoint|endpoint.*grant|endpoint.*permission|端点.*授权/i.test(label))
        return '请先在酒馆确认该模型端点的授权。';
    if(/\b(401|403)\b/.test(label)) return 'API 拒绝访问，请在酒馆核对密钥和模型权限。';
    if(/\b429\b/.test(label)) return 'API 限流或额度不足，稍后再试。';
    if(/timeout|超时/i.test(label)) return '模型请求超时。';
    return '模型请求失败，请在酒馆核对连接、模型和端点授权。';
}

export async function sendQuiet(service,route,proxies,{messages,tokens,defaults,sample,beforeSend},signal) {
    // Without type=quiet TT can turn an HTTP error into an ordinary assistant
    // reply, which must never become a proposed line for the character chat.
    const payload={...route.fields,messages,type:'quiet',stream:false,n:1,max_tokens:tokens};
    requireField(Array.isArray(messages) && messages.length && Number.isInteger(tokens) && tokens>0 && tokens<=32768);
    if(!defaults) for(const key of sampleFields) {
        if(Number.isFinite(sample?.[key])) payload[key]=sample[key];
    }
    if(route.fields.reverse_proxy) {
        const proxy=route.preset?proxyPreset(proxies,route.preset):null;
        if(proxy && trim(proxy.url)!==payload.reverse_proxy) throw new ConnectionError('代理地址已变化，请重新确认连接。');
        const password=proxy?.password;
        payload.proxy_password=typeof password==='string'?password:'';
    }
    signal.throwIfAborted();
    beforeSend?.();
    let response;
    try {
        response=await service.sendRequest(payload,true,signal);
    } catch(error) {
        signal.throwIfAborted();
        throw new ConnectionError(reason(error));
    }
    signal.throwIfAborted();
    if(!trim(response?.content)) throw new ConnectionError('模型没有返回文本。请核对模型及输出上限。');
    return response.content;
}

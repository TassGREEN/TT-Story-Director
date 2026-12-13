import { BridgeFault } from './contract.js';
import { redact } from './probes.js';

// A provider can take minutes. Do not keep a bridge ticket open, resend on
// timeout, or retain prompts, model text, file names or chat identifiers here.
export function createJobs(record) {
    let current=null,seq=0;
    const busy=()=>current?.state==='running';
    function launch(kind,task) {
        if(busy()) throw new BridgeFault('busy');
        const job=current={id:++seq,kind,state:'running',startedAt:Date.now()};
        const finish=(state,data)=>{
            Object.assign(job,data,{state,durationMs:Date.now()-job.startedAt});
            record(kind,'codex',state==='succeeded'?'ok':'error');
        };
        // Start synchronously in the reviewed call, not in a later queue.
        task().then(data=>finish('succeeded',data),()=>finish(kind==='tt_chat_send'?'unconfirmed':'failed'));
        return {accepted:true,job:{...job},note:'已提交，不要重发。请用 tt_status 的 lastJob 核对结果。'};
    }
    return {launch,busy,snapshot:()=>current?{...current}:null};
}

function target(ctx) {
    return {id:ctx.getCurrentChatId?.() || ctx.chatId,character:ctx.characterId,group:ctx.groupId,
        avatar:ctx.characters?.[ctx.characterId]?.avatar,chat:ctx.chat,count:ctx.chat?.length,
        user:ctx.name1,role:ctx.name2,api:ctx.mainApi};
}
const same=(a,b)=>Object.keys(a).every(k=>a[k]===b[k]);
function single(ctx) {
    const t=target(ctx);
    if((t.group!=null && t.group!=='') || !t.id || t.character==null || !Array.isArray(t.chat)) throw new BridgeFault('noChat');
    return t;
}
function ensureTarget(context,before) {
    if(!same(before,target(context()))) throw new BridgeFault('stale');
}
// This label stays inside the local approval dialog.
const label=t=>'当前单聊：'+JSON.stringify(String(t.role??''))+' · '+JSON.stringify(String(t.id));

export async function testGeneration({context,review,jobs},{prompt='只回复 OK，不要添加其他内容。'}) {
    const ctx=context();
    if(typeof ctx.generateRaw!=='function') throw new BridgeFault('unavailable');
    const before=target(ctx);
    return review({title:'向主聊天模型发送一次测试？',confirmLabel:'发送测试',
        detail:'调用 TT generateRaw，期望最多 64 个输出 token，不追加聊天。可能计费，现有插件仍可加工请求。只回传耗时、字符数和是否为 OK。',
        preview:prompt},()=>{
        ensureTarget(context,before);
        return jobs.launch('tt_test_generation',async()=>{
            const answer=await context().generateRaw({prompt,responseLength:64,trimNames:false});
            if(typeof answer!=='string' || !answer.trim()) throw new BridgeFault('unknown');
            return {chars:answer.length,matchesOK:/^OK[.!。！]?$/i.test(answer.trim())};
        });
    });
}

function tail({chat},limit) {
    const messages=[];
    for(let i=chat.length-1;i>=0 && messages.length<limit;i--) {
        const m=chat[i];
        if(!m || m.is_system || typeof m.mes!=='string') continue;
        messages.unshift({index:i,role:m.is_user?'user':'character',text:redact(m.mes,1200),truncated:m.mes.length>1200});
    }
    return {messages};
}
export async function readChat({context,review},{limit=1}) {
    const before=single(context());
    const result=tail(before,limit);
    if(!result.messages.length) return result;
    const preview=JSON.stringify(result,null,2);
    return review({title:'将这些单聊片段交给 Codex？',confirmLabel:'发送所示片段',
        detail:label(before)+'\n只发送下方内容，可能包含私人信息，请逐条核对。',preview},()=>{
        ensureTarget(context,before);
        if(JSON.stringify(tail(before,limit),null,2)!==preview) throw new BridgeFault('stale');
        return result;
    });
}

export function emptyComposer() {
    const input=globalThis.document?.getElementById('send_textarea');
    const file=globalThis.document?.getElementById('file_form_input');
    if(!input || !file?.files) throw new BridgeFault('unavailable');
    if(input.value!=='' || input.disabled || input.readOnly || file.files.length ||
        document.querySelector('#curEditTextarea, .reasoning_edit_textarea, .mes_edit_textarea')) throw new BridgeFault('draft');
    return input;
}

export async function sendChat({context,host,review,jobs},{text,generate=false}) {
    const before=single(context());
    const input=emptyComposer();
    const message=text.replace(/\r\n?/g,'\n');
    const method=generate?'sendTextareaMessage':'sendMessageAsUser';
    if(typeof host?.[method]!=='function') throw new BridgeFault('unavailable');
    const last=before.chat.at(-1),content=last?.mes;
    return review({title:generate?'发送消息并请求角色回复？':'追加一条用户消息？',
        detail:label(before)+'\n发送身份：'+JSON.stringify(String(before.user??''))+
            (generate?'。将按酒馆发送流程提交当前对话，可能调用模型、Agent 和工具并产生费用。':
                '。消息会写入聊天，不主动请求回复。')+
            '\n现有正则和插件可能处理消息或触发额外请求。',preview:message,
        confirmLabel:generate?'发送并生成':'仅追加消息'},()=>{
        ensureTarget(context,before);
        if(emptyComposer()!==input || before.chat.at(-1)!==last || last?.mes!==content) throw new BridgeFault('stale');
        return jobs.launch('tt_chat_send',async()=>{
            if(generate) {
                // Use TT's normal composer route (including its existing model
                // and Agent selection). Never clear a draft or retry a no-op.
                input.value=message;
                await host.sendTextareaMessage();
            } else {
                await host.sendMessageAsUser(message,undefined);
            }
            const after=target(context());
            const added=before.chat[before.count];
            if(!same({...before,count:after.count},after) || !added?.is_user || added.mes!==message)
                throw new BridgeFault('unknown');
            const reply=before.chat.slice(before.count+1).some(m=>m && !m.is_user && !m.is_system && m.mes?.trim());
            if(generate && !reply) throw new BridgeFault('unknown');
            return {userMessageObserved:true,replyObserved:reply};
        });
    });
}

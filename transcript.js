import {userText} from './sessions.js';
import {attachedNotes,visibleText} from './sessions-branch.js';
import {el,div,text,icon,row,btn,compactBtn,codeBlock,flag,time} from './elements.js';
import {CATALOG,toolId} from './catalog.js';

// No raw tool arguments, provider metadata or reasoning is injected into the page.
const local=new Map(CATALOG.map(t=>[toolId(t.name),t.title]));
const whitelist=['p','ul','ol','li','pre','code','em','strong','del','blockquote','hr','br','h1','h2','h3','h4','h5','table','thead','tr','th','td','tbody','b','i'];
let converter,purify;
export async function loadMarkdown() {
    const lib=await import('/lib.js');
    converter=new lib.showdown.Converter({tables:true,strikethrough:true,simpleLineBreaks:true,noHeaderId:true});
    purify=lib.DOMPurify;
}
function prose(value,copy) {
    const block=div('prose');
    if (purify && converter) {
        try {
            block.innerHTML=purify.sanitize(converter.makeHtml(value),{ALLOWED_TAGS:whitelist,ALLOWED_ATTR:[],ALLOW_DATA_ATTR:false});
            for(const pre of block.querySelectorAll('pre')) {
                const source=pre.innerText||pre.textContent;
                pre.before(btn('复制代码',()=>copy(source),{symbol:'copy',cls:'codecopy small'}));
            }
            if (block.textContent.trim()) return block;
        } catch { /* Plain text fallback for Markdown parser errors. */ }
    }
    block.classList.add('plain');
    block.textContent=value;
    return block;
}
function chatText(entry) {
    if(entry.message.role==='user') return userText(entry);
    return visibleText(entry.message.parts.filter(p=>p.type==='text').map(p=>p.text).join('\n')).trim();
}
export function renderMessage(entry,actions) {
    const {message,compaction}=entry;
    if(compaction) return div('milestone',icon('archive'),'已压缩上下文 · '+compaction.tokensBefore+' → '+compaction.tokensAfter);
    if(!['user','assistant','tool'].includes(message.role)) return null;
    const group=div('line-group');
    if(message.role!=='tool') {
        const content=chatText(entry);
        if (content) {
            const user=message.role==='user';
            const tools=row(compactBtn('copy','复制消息',()=>actions.copy(content)));
            if (user) {
                tools.append(btn('重发',()=>actions.branch(entry,false),{symbol:'fork',cls:'small branch'}),
                    btn('编辑',()=>actions.branch(entry,true),{symbol:'edit',cls:'small branch'}));
            }
            group.append(div('turn '+(user?'human':'agent'),
                div('turn-head',user?null:icon('feather'),text(user?'你':'应用内助手'),text(time(entry.createdAt),'timestamp')),
                user?div('plain bubble',content):prose(content,actions.copy),tools));
            const notes=attachedNotes(entry);
            if(notes) group.append(el('details','memory-line',el('summary','','已带入共享笔记 · 查看本次快照'),div('plain',notes)));
        }
    }
    for(const part of message.parts) {
        const result=part.type==='toolResult'?part.result:null;
        const call=part.type==='toolCall'?part.call:result;
        if(!call) continue;
        const name=local.get(call.toolId)||String(call.toolId).replace(/^(?:extension\/|builtin:)/,'');
        const status=result?flag(result.isError?'失败':'完成',result.isError?'red':'green'):flag('调用');
        const line=row(icon('tools'),text(name,'tool-name'),status);
        if(result && local.has(call.toolId) && result.content && !result.isError) {
            const detail=el('details','tool-call',el('summary','',line),codeBlock(result.content.slice(0,6000)));
            group.append(detail);
        } else group.append(div('tool-call',line));
    }
    group.dataset.seq=entry.seq;
    return group.childNodes.length?group:null;
}

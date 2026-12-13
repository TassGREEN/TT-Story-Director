import {userText,visibleText} from '../sessions-branch.js';
import {validId} from './document.js';

export const TURNS=6, CHARS=4000;
const INPUT=12000, OUTPUT=4000;
const invalid=()=>{throw Error('会话或读取位置已变化。');};
const high=c=>c>=0xd800 && c<=0xdbff;
function clip(text,size) {
    return text.slice(0,high(text.charCodeAt(size-1))?size-1:size);
}

// This is deliberately narrower than the bridge's log redactor. Keep prose,
// indentation and ordinary URLs. Never treat this best-effort filter as consent.
export function clean(text) {
    return visibleText(text)
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,'')
        .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[已隐藏私钥]')
        .replace(/(?:authorization|cookie|password|passwd|api[_ -]?key|private[_ -]?key|(?:access|refresh)?[_ -]?token|secret|密钥|密码|令牌)["']?\s*[:=：][^\n\r]*/gi,'[已隐藏凭据]')
        .replace(/\b(?:bearer|basic)\s+[a-z0-9._~+/-]+=*|\b(?:sk-|AIza|gh[pousr]_|github_pat_|eyJ)[a-z0-9._/-]{6,}/gi,'[已隐藏凭据]')
        .replace(/(https?:\/\/)[^/\s@]+@/gi,'$1[已隐藏]@');
}

export function titleOf(session) {
    return clip(clean(String(session.title??'').split(/\s*【砚台(?:共享笔记|分支)/)[0]).trim(),120)||'未命名';
}
export function visible(entry) {
    const {message,compaction}=entry;
    if(compaction || (message.role==='user' && entry.origin) || !['user','assistant'].includes(message.role)) return '';
    return clean(message.role==='user'?userText(entry):
        message.parts.filter(p=>p.type==='text' && typeof p.text==='string').map(p=>p.text).join('\n')).trim();
}
export function sameSession(a,b) {
    return Boolean(a && b && validId(a.id) && a.id===b.id && typeof a.createdAt==='string' && a.createdAt===b.createdAt);
}

export async function page(sessions,session,beforeSeq,limit=50) {
    const result=await sessions.read({sessionId:session.id,limit,...(beforeSeq?{beforeSeq}:{})});
    const {messages,nextBeforeSeq,activeRun,lastSeq}=result;
    if(!sameSession(session,result.session) || !Number.isSafeInteger(lastSeq) || lastSeq<0 ||
        (activeRun && session.id!==activeRun.sessionId) ||
        !Array.isArray(messages) || messages.length>limit || messages.some((m,i)=>!Number.isSafeInteger(m.seq) ||
            m.seq<1 || m.seq>lastSeq || !validId(m.runId) || (beforeSeq && m.seq>=beforeSeq) || (i && m.seq<=messages[i-1].seq)) ||
        (nextBeforeSeq!=null && (!messages.length || nextBeforeSeq!==messages[0].seq))) invalid();
    return result;
}

// TT can edit/resend the latest user turn and reuse sequence numbers. The
// replaced Run id changes, so its old summary must not travel to a new chat.
export async function matchesCursor(sessions,session,entry) {
    if(!sameSession(session,entry)) return false;
    const msg=(await page(sessions,session,entry.seq+1,1)).messages[0];
    return msg?.seq===entry.seq && msg.runId===entry.runId;
}

export async function transcript(sessions,session,{limit=8,beforeSeq,offset=0},signal) {
    const data=await page(sessions,session,beforeSeq,limit);
    signal.throwIfAborted();
    const messages=[];
    let next=data.nextBeforeSeq?{beforeSeq:data.nextBeforeSeq}:null,remaining=OUTPUT;
    if(offset && data.messages.at(-1)?.seq!==beforeSeq-1) invalid();
    for(const entry of data.messages.slice().reverse()) {
        const body=visible(entry);
        if(offset && (offset>=body.length || high(body.charCodeAt(offset-1)))) invalid();
        if(!body) continue;
        if(remaining<2) {next={beforeSeq:entry.seq+1};break;}
        const text=clip(body.slice(offset),remaining);
        const more=offset+text.length<body.length;
        messages.unshift({seq:entry.seq,role:entry.message.role,text,...(offset || more?{offset,more}:{})});
        if(more) {next={beforeSeq:entry.seq+1,offset:offset+text.length};break;}
        remaining-=text.length;
        offset=0;
    }
    return {sessionId:session.id,messages,next:next?{sessionId:session.id,limit,...next}:null};
}

// Read only a bounded, recent suffix. Stop at the last checkpoint, at the
// opt-in date, or at the input budget. Never replay a tool, branch or note.
export async function batch(sessions,session,cursor,since,signal) {
    const messages=[],replies=new Set(),pairs=new Set();
    let chars=0,tail,beforeSeq,partial=false;
    outer:for(let i=0;i<8;i++) {
        signal.throwIfAborted();
        const data=await page(sessions,session,beforeSeq);
        if(data.activeRun) return null;
        tail??=data.messages.at(-1);
        if(!tail || data.lastSeq!==tail.seq) return null;
        for(const entry of data.messages.slice().reverse()) {
            if(entry.seq<=(cursor?.seq??0) || (since && !(Date.parse(entry.createdAt)>=since))) break outer;
            let text=visible(entry);
            if(!text) continue;
            const role=entry.message.role;
            if(role==='assistant') replies.add(entry.runId);
            else if(replies.has(entry.runId)) pairs.add(entry.runId);
            if(text.length>INPUT-chars) {
                partial=true;
                text=clip(text,INPUT-chars);
            }
            if(text) messages.unshift({role,text});
            chars+=text.length;
            if(chars>=INPUT-1 || messages.length>=80) {
                partial=true;
                break outer;
            }
        }
        beforeSeq=data.nextBeforeSeq;
        if(!beforeSeq) break;
        if(i===7) partial=true;
    }
    if(!tail || !messages.length || !replies.has(tail.runId)) return null;
    return {seq:tail.seq,runId:tail.runId,messages,partial,ready:pairs.size>=TURNS || chars>=CHARS};
}

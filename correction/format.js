import {insist} from './targets.js';

// The model never receives a complete chat object. Freeze opaque blocks before
// building a prompt, and repeat the scan after splicing the replacements back.
const story=new Set('game story content 正文 maintext main_text mainbody narrative story_content scene plot 正文内容 剧情 对话 dialogue'.split(' '));
const layout=new Set([...story,...'details summary p br hr div span b i u s em strong blockquote ul ol li table thead tbody tr td th h1 h2 h3 h4 h5 h6'.split(' ')]);
const voidTags=new Set('br hr img input meta link area base col embed param source track wbr statusplaceholderimpl statusplaceholder'.split(' '));
const hidden=/^(?:think(?:ing)?|thoughts?|analysis|reasoning|cot|思考|思维链|内心思考|推理|scratchpad|script|style|svg|iframe|object|textarea|pre|code|head|html|form|template|noscript|tool_call|tool_response)$/i;
const state=/^(?:updatevariable|variableupdate|jsonpatch|update|variables?|stat_data|status(?:_?bar)?|状态栏|状态|变量更新|变量|choices|options|选项|report_nya~?|bbi_image|bbs_start|bbs_end|摘要|小结|summary_data)$/i;
const marker=/⟦\d+·[^⟧]+⟧/g;
const simple=/<(\/?)([a-zA-Z0-9_\u3400-\u9fff]+)(\/?)>/g;
const ambiguous='含残缺的隐藏、变量、脚本或代码块，无法保证原样保留。请先核对该楼。';
const unsafe='校正稿改动了保护块或带有新的脚本、宏、命令或链接，未写入。';
const tooLong='回复过长或结构过于复杂，请减少楼层或手动处理。';
const matchTag=/^([<＜])\s*([/／]?)\s*([a-zA-Z_\u3400-\u9fff][\w:.~\-\u3400-\u9fff]*)(?=[\s/／>＞])((?:"[^"]*"|'[^']*'|[^"'<>＜＞])*)[>＞]/;
const trailing=/⟦\d+·(?:状态|变量|附录|代码)⟧$/;
const brokenAngle=/^([<＜])[\t ]*([/／]?)[\t ]*([a-zA-Z0-9_\u3400-\u9fff]+)[\t ]*(?=$|[\r\n<＜])/;
const nameOf=t=>t.toLowerCase();

function blockEnd(raw,from,name) {
    // Names come from the restricted character class in matchTag.
    const token=new RegExp('[<＜]\\s*([/／]?)\\s*'+name.replaceAll('.','\\.')+'(?=[\\s/／>＞])[^<>＜＞]*[>＞]','igu');
    token.lastIndex=from;
    let depth=1,match;
    while((match=token.exec(raw))) {
        if(match[1]) depth--;
        else if(!/[/／]\s*[>＞]$/.test(match[0])) depth++;
        if(!depth) return token.lastIndex;
    }
    return -1;
}
function endOf(raw,offset,token) {
    const end=raw.indexOf(token,offset);
    insist(end>=offset,ambiguous);
    return end+token.length;
}
function macroEnd(raw,offset) {
    let depth=1;
    const pair=/\{\{|\}\}/g;
    pair.lastIndex=offset;
    let m;
    while((m=pair.exec(raw))) {
        if(m[0]==='{{') depth++;
        else if(--depth===0) return pair.lastIndex;
    }
    insist(false,ambiguous);
}

export function protect(raw) {
    insist(typeof raw==='string' && raw.length<=160000,tooLong);
    insist(!/[⟦⟧\0]/u.test(raw),'原文含校正占位符或特殊控制字符，请手动处理。');
    const vault=[];
    let text='',last=0,count=0;
    const scan=/<!--|<%|\{\{|\x60+|~{3,}|[<＜]|!?\[[^\]\n]{0,256}\]\([^\n]*?\)|(?:https?:\/\/|data:|javascript:)[^\s<>"']+|\[\[[^\n]*?\]\]/gi;
    let match;
    while((match=scan.exec(raw))) {
        insist(++count<=1500,tooLong);
        const start=match.index,token=match[0];
        let end=scan.lastIndex,kind='保留',opening='';
        if(token==='<!--') end=endOf(raw,end,'-->');
        else if(token==='<%') end=endOf(raw,end,'%>');
        else if(token==='{{') end=macroEnd(raw,end);
        else if(/^[\x60~]/.test(token)) {kind='代码';end=endOf(raw,end,token);}
        else if(token==='<' || token==='＜') {
            const tag=raw.slice(start,start+4096).match(matchTag);
            if(!tag) {
                const broken=raw.slice(start,start+128).match(brokenAngle);
                if(broken && layout.has(nameOf(broken[3])) &&
                    !raw.slice(start+broken[0].length).match(/^\s+[\w-]+\s*=/)) continue;
                // A literal less-than is prose. Don't accidentally expose the
                // tail of an unparsed private tag or a malformed template.
                insist(!/^\s*[/／!]?\s*[a-zA-Z_\u3400-\u9fff%]/.test(raw.slice(end,end+40)),ambiguous);
                continue;
            }
            const [, ,close,name,attrs]=tag,key=nameOf(name);
            end=start+tag[0].length;
            const selfClosing=/[/／]\s*$/.test(attrs);
            const plain=attrs.replace(/[/／]\s*$/,'').trim()==='';
            const label=key==='details' && !close && !selfClosing &&
                raw.slice(end,end+600).match(/^\s*<summary\b[^>]*>([\s\S]*?)(?:<\/summary\s*>|$)/i)?.[1];
            const privateDetails=label && /思考|推理|内心|状态|摘要|总结|变量|回顾|选项|think|analysis|reasoning|status|choices|options|summary|cot\b/i.test(label.replace(/<[^>]*>/g,''));
            if(privateDetails) {
                end=blockEnd(raw,end,key);
                insist(end>=0,ambiguous);
                kind='状态';
            } else if(layout.has(key) && plain) {
                scan.lastIndex=end;
                continue;
            } else if(layout.has(key) && !close && !selfClosing && !voidTags.has(key)) opening=name;
            else if(!voidTags.has(key) && !selfClosing) {
                const sensitive=hidden.test(key) || state.test(key);
                if(close) insist(!sensitive,ambiguous);
                else {
                    const final=blockEnd(raw,end,key);
                    if(final>=0) end=final;
                    else insist(!sensitive,ambiguous);
                }
                kind=state.test(key)?'变量':hidden.test(key)?'保留':'附录';
            } else if(key.startsWith('status')) kind='状态';
        }
        const key='⟦'+vault.length+'·'+kind+'⟧';
        text+=raw.slice(last,start)+key;
        vault.push({key,raw:raw.slice(start,end),opening});
        last=scan.lastIndex=end;
    }
    text+=raw.slice(last);
    return {text,vault};
}

function normalizeTags(text) {
    return text.replace(/[<＜][ \t]*([/／]?)[ \t]*([a-zA-Z0-9_\u3400-\u9fff]+)(?=[ \t]*(?:$|[\r\n<＜⟦]))/g,
        (full,close,name)=>layout.has(nameOf(name))?'<'+(close?'/':'')+name+'>':full)
        .replace(/[<＜]\s*([/／]?)\s*([a-zA-Z0-9_\u3400-\u9fff]+)\s*([/／]?)\s*[>＞]/g,
        (full,close,name,self)=>layout.has(nameOf(name))?'<'+(close?'/':'')+name+(self?'/':'')+'>':full);
}
// Recognize both plain structural tags and an immutable opening tag with
// attributes. Never synthesize or repeat attributes, scripts or template code.
function tags({text,vault}) {
    const out=[];
    for(const m of text.matchAll(simple)) {
        if(layout.has(nameOf(m[2]))) out.push({at:m.index,value:m[0],name:m[2],close:!!m[1],self:!!m[3]});
    }
    for(const m of text.matchAll(marker)) {
        const name=vault[Number(m[0].slice(1,m[0].indexOf('·')))]?.opening;
        if(name) out.push({at:m.index,value:m[0],name,close:false,self:false});
    }
    return out.sort((a,b)=>a.at-b.at);
}
const closing=name=>'</'+name+'>';
function balance(doc,repair) {
    const stack=[];
    let out='',at=0,previous;
    const all=tags(doc);
    for(const tag of all) {
        const {name,value}=tag,key=nameOf(name),between=doc.text.slice(at,tag.at);
        out+=between;
        at=tag.at+value.length;
        if(!tag.close) {
            if(repair && !tag.self && tag===all.at(-1) && stack.at(-1)===name && story.has(key) &&
                !doc.text.slice(at).replace(marker,'').trim()) {
                // <story>text<story> is a missing slash, not an empty nested story.
                out+=closing(stack.pop());
                continue;
            }
            out+=value;
            if(!tag.self && !voidTags.has(key)) stack.push(name);
        } else if(!tag.self && name===stack.at(-1)) {
            stack.pop();
            out+=value;
        } else {
            if(!repair || tag.self) return null;
            const found=stack.findLastIndex(n=>nameOf(n)===key);
            if(found>=0) {
                while(stack.length>found) out+=closing(stack.pop());
            } else if(previous===value && !between.trim()) {
                // Duplicate closing tag, no corresponding outer opening.
            } else if(stack.length===1 && story.has(key) && story.has(nameOf(stack[0]))) {
                out+=closing(stack.pop());
            } else if(all.length===1 && story.has(key) && out.trim() && !out.includes('⟦')) {
                out='<'+name+'>'+out+value;
            } else return null;
        }
        previous=value;
    }
    const tail=doc.text.slice(at);
    if(!stack.length) return out+tail;
    if(!repair) return null;
    // A closing bracket for the story belongs before a trailing state block.
    let prefix=tail.trimEnd(),m;
    while((m=trailing.exec(prefix))) prefix=prefix.slice(0,m.index).trimEnd();
    return out+prefix+stack.reverse().map(closing).join('')+tail.slice(prefix.length);
}

export function localFormat(doc) {
    return balance({...doc,text:normalizeTags(doc.text)},true);
}

// Explicit reference only. A single, unambiguous wrapper can be restored
// without a model or borrowing a single word from the reference reply.
export function wrapLike(doc,shape) {
    const match=shape.match(/^<([\w\u3400-\u9fff]+)>…<\/\1>$/);
    if(!match || !story.has(nameOf(match[1])) || /[<>＜＞⟦]/.test(doc.text)) return null;
    return '<'+match[1]+'>'+doc.text+closing(match[1]);
}

export function referenceShape(doc) {
    if(!doc || balance(doc,false)===null || !doc.text.trim()) return '';
    // Retain layout, not even a short excerpt of another reply.
    const shape=doc.text.replace(marker,'◇').replace(/<[^<>]+>|[^<>]+|[<>]/g,part=>
        /^<\/?[\w\u3400-\u9fff]+\/?>$/.test(part) && layout.has(nameOf(part.replace(/[<>/]/g,'')))
            ?part:part.replace(/[^\s*#_~|“”「」『』◇]+/gu,'…')).replace(/[ \t]+/g,' ').trim();
    return shape.length<=1400 && /[<>*“「『◇#|\n]/.test(shape)?shape:'';
}
export const prose=text=>normalizeTags(text).replace(marker,'').replace(simple,'').trim();
function letters(text) {
    // The format mode may change typography, never narrative words, dates,
    // dialogue, or the location of a frozen block relative to the words.
    return normalizeTags(text).replace(simple,(v,slash,name)=>layout.has(nameOf(name))?'':v)
        .replace(/^\s*(?:#{1,6}\s+|>\s*|[-+]\s+)/gm,'')
        .replace(/[\s*~_|“”‘’「」『』"']/gu,'');
}

export function restore(doc,next,mode) {
    insist(typeof next==='string' && next.length<=Math.min(70000,doc.text.length*2+512) &&
        prose(next).length>=Math.max(1,Math.floor(prose(doc.text).length*0.25)), '校正稿为空或改动幅度异常，未写入。');
    const refs=next.match(marker)??[];
    insist(refs.length===doc.vault.length && refs.every((key,i)=>key===doc.vault[i].key),unsafe);
    const guards=s=>s.match(/^\s*\/[^\n]*|\}\}|%>|<%|\{\{|\x60+|~{3,}|\[\[|\]\(|javascript:|data:|https?:\/\/|[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/gim)??[];
    insist(JSON.stringify(guards(doc.text))===JSON.stringify(guards(next)),unsafe);
    if(mode==='format') {
        insist(letters(next)===letters(doc.text),'格式校正不能改变正文，已拦下改写。');
        insist(next===normalizeTags(next) && balance({...doc,text:next},false)!==null,'校正后仍有未配对的标签，未写入。');
    } else {
        const shape=s=>JSON.stringify(s.split(/(<[^>]*>|[<>＜＞]|⟦\d+·[^⟧]+⟧)/g)
            .map((part,i)=>i%2?part:Boolean(part.trim())));
        insist(shape(next)===shape(doc.text),'文字校正不能增加、删除或重排标签，请先单独修格式。');
    }
    let i=0;
    const raw=next.replace(marker,()=>doc.vault[i++].raw);
    const checked=protect(raw);
    insist(checked.text===next && checked.vault.length===doc.vault.length &&
        checked.vault.every((v,i)=>v.raw===doc.vault[i].raw),unsafe);
    return raw;
}

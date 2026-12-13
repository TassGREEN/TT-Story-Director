// Static hints only. Never run an installed expression, macro, template, or
// user script, render HTML, or use a variable reader that initializes state.
import {HELPER,TEMPLATE,formatSource} from '../diagnostics-plugins.js';
import {protect,localFormat} from './format.js';

const own=(obj,key)=>obj!=null?Object.getOwnPropertyDescriptor(obj,key)?.value:undefined;
const attempt=fn=>{try {return fn();} catch {return undefined;}};
const isNumber=n=>Number.isSafeInteger(n) && n>=0 && n<=99999999;
const snippet=(s,n)=>typeof s==='string'?s.slice(0,n):'';
const stateTag=/statusplaceholder|status_?bar|stat_data|状态栏|<status\b|<状态[ />]/i;
const frontend=/html>|<head>|<body/;
const scopeNames={global:'全局',character:'角色',preset:'预设'};

function sources(settings) {
    const disabled=own(settings,'disabledExtensions');
    const off=id=>Array.isArray(disabled) && disabled.includes(id);
    const helper=!off(HELPER) && formatSource(HELPER);
    const ejs=!off(TEMPLATE) && formatSource(TEMPLATE);
    const features=attempt(()=>ejs?ejs.getFeatures():null);
    return {helper,features,render:helper?own(own(settings,'tavern_helper'),'render'):null,off};
}

// The Helper exposes OpenAI's in-use preset, not every backend's preset.
// Confirm TT's separate scope grants before counting display candidates.
function readScope(type,ctx,settings,helper) {
    const label=scopeNames[type];
    let allowed=true;
    if(type==='character') {
        allowed=attempt(()=>own(helper,'isCharacterTavernRegexesEnabled')?.call(helper));
        if(typeof allowed!=='boolean' && settings) {
            const list=own(settings,'character_allowed_regex');
            allowed=Array.isArray(list) && list.includes(ctx.characters[ctx.characterId].avatar);
        }
    }
    if(type==='preset') {
        const manager=attempt(()=>ctx.getPresetManager?.());
        if(manager?.apiId!=='openai') return {label,reason:'无法核对当前预设'};
        const name=attempt(()=>manager.getSelectedPresetName());
        const list=own(own(settings,'preset_allowed_regex'),'openai');
        allowed=name && settings?Array.isArray(list) && list.includes(name):null;
    }
    if(allowed!==true) return {label,reason:allowed===false?'未授权':'授权未知'};
    const rows=attempt(()=>helper.getTavernRegexes({type}));
    if(!Array.isArray(rows)) return {label,reason:'读取失败'};
    const rules=[];
    for(let i=0;i<Math.min(300,rows.length);i++) {
        const row=rows[i];
        if(own(own(row,'source'),'ai_output')!==true) continue;
        const find=snippet(own(row,'find_regex'),4096),replace=own(row,'replace_string');
        const related=stateTag.test(snippet(own(row,'script_name'),120)+' '+find+' '+snippet(replace,2048));
        rules.push({n:i+1,related,empty:typeof replace==='string' && replace.length<=2048 && !replace.trim(),
            enabled:own(row,'enabled')===true && !!find,
            display:own(own(row,'destination'),'display')===true,
            prompt:own(own(row,'destination'),'prompt')===true,
            min:own(row,'min_depth'),max:own(row,'max_depth')});
    }
    return {label,rules,partial:rows.length>300};
}

function regexHints(scopes,depth) {
    if(typeof scopes==='string') return scopes;
    const hints=[],counts=[];
    for(const {label,reason,rules,partial} of scopes) {
        if(reason) {counts.push(label+'（'+reason+'）');continue;}
        let count=0;
        for(const rule of rules) {
            const why=!rule.enabled?'未启用':!rule.display?(rule.prompt?'只作用于提示':'不在显示阶段'):
                isNumber(rule.min) && depth<rule.min?'最小深度 '+rule.min:
                isNumber(rule.max) && depth>rule.max?'最大深度 '+rule.max:'';
            if(!why) count++;
            if(rule.related && hints.length<4) hints.push(label+'第 '+rule.n+' 条'+
                (why?'（'+why+'）':rule.empty?'（空替换，可能隐藏）':'（显示候选）'));
        }
        counts.push(label+' '+count+(partial?'（仅查前 300 条）':''));
    }
    return '显示正则候选（深度 '+depth+'）：'+counts.join('、')+'。'+
        (hints.length?'疑似状态栏规则：'+hints.join('、')+'。':'');
}

function renderHints({helper,render,off},allDepth,visibleDepth,text) {
    if(off(HELPER)) return '酒馆助手已停用。';
    if(!helper) return '酒馆助手接口不可用。';
    const enabled=own(render,'enabled'),limit=own(render,'depth'),skip=own(render,'depth_ignore_hidden');
    if(enabled===false) return '酒馆助手：前端渲染已关闭。';
    if(enabled!==true || !isNumber(limit)) return '酒馆助手：无法核对前端渲染开关或范围。';
    const at=(skip?visibleDepth:allDepth)+1;
    const scope=!limit?'前端不限楼数':typeof skip!=='boolean' && visibleDepth!==allDepth?'最近 '+limit+' 条，计数方式未知':
        '前端仅最近 '+limit+' 条'+(skip?'非系统消息':'消息')+'，本楼倒数第 '+at+' 条'+(at>limit?'，超出范围':'，在范围内');
    const hint=frontend.test(text)?/[\x60~]{3}|<pre\b/i.test(text)?'有 HTML 和代码块线索。':'有 HTML 线索，未见常见代码围栏。':'';
    return '酒馆助手：'+scope+'。'+hint;
}

// Look up a bounded literal path only. A final data descriptor is evidence
// of a stored key, not a truth value. Do not invoke getters or enumerate maps.
function hasPath(row,path) {
    for(const part of path) {
        if(!row || typeof row!=='object') return false;
        const entry=Object.getOwnPropertyDescriptor(row,part);
        if(!entry || !Object.hasOwn(entry,'value')) return false;
        row=entry.value;
    }
    return true;
}
function variables(keys,msg,ctx,settings) {
    if(!keys.size) return '';
    const stores=[own(own(msg,'variables'),own(msg,'swipe_id')??0),
        own(own(ctx,'chatMetadata'),'variables'),own(own(settings,'variables'),'global')];
    let missing=0;
    for(const key of keys) if(!stores.some(row=>hasPath(row,key.split('.')))) missing++;
    return '简单变量引用 '+keys.size+' 个，'+(missing?'其中 '+missing+' 个未在该版本、聊天或全局存量中找到（运行时可能补齐）。':'存量中均有同名路径。');
}

function scanTemplates(text) {
    let start=-1,blocks=0,conditional=false,broken=false,inCode=false,fence=false,partial=false;
    const keys=new Set();
    for(const match of text.matchAll(/<%|%>|&lt;%|%&gt;|^(?: {0,3})(?:\x60{3,}|~{3,})/gim)) {
        const token=match[0];
        if(!token.includes('%')) {fence=!fence;continue;}
        if(token.endsWith('%')) {
            if(start!==-1) broken=true;
            start=match.index+token.length;
            inCode ||= fence;
        } else if(start===-1) broken=true;
        else {
            const code=text.slice(start,match.index);
            start=-1;
            conditional ||= /\b(?:if|else|switch|case)\b|\?|&&/.test(code);
            for(const call of code.matchAll(/\bgetvar\s*\(\s*(['"])([\w$\u3400-\u9fff.-]{1,100})\1\s*\)/gi)) {
                const parts=call[2].split('.');
                if(parts.length>6 || parts.some(p=>!p || ['__proto__','prototype','constructor'].includes(p))) continue;
                if(keys.size>=48) {partial=true;break;}
                keys.add(call[2]);
            }
            if(++blocks>=128) {partial=true;break;}
        }
    }
    return {blocks,conditional,keys,broken:broken || start!==-1,inCode,partial};
}
function templateHints({features,off},text,depth,msg,ctx,settings) {
    const marker=own(own(msg,'is_ejs_processed'),own(msg,'swipe_id')??0)===true;
    const enabled=own(features,'enabled'),render=own(features,'render_enabled'),limit=own(features,'depth_limit');
    const scope=off(TEMPLATE)?'插件已停用':!features?'接口不可用':enabled===false?'总开关关闭':render===false?'消息渲染关闭':
        enabled!==true || render!==true?'开关未知':limit===-1?'消息渲染不限深度':isNumber(limit)?
            '消息深度 '+depth+'，上限 '+limit+(depth>limit?'，超出范围':'，在范围内'):'渲染深度未知';
    const scan=scanTemplates(text);
    const hints=['提示词模板：'+scope+'。'];
    if(scan.broken) hints.push('疑似模板分隔符未配对。');
    if(scan.blocks) hints.push('正文有 '+scan.blocks+' 个模板片段'+(scan.conditional?'，含条件线索（未求值）':'')+'。');
    if(scan.inCode && own(features,'code_blocks_enabled')===false) hints.push('显示阶段不处理代码块。');
    if(scan.blocks && own(features,'raw_message_evaluation_enabled')===false) hints.push('原文求值已关闭。');
    if(marker) hints.push('有处理标记，不代表执行成功。');
    if(features && scan.keys.size) hints.push(variables(scan.keys,msg,ctx,settings));
    if(scan.partial) hints.push('模板较多，只检查了部分引用。');
    return hints.join('');
}

function structure(text) {
    const clues=[];
    try {
        // A large number of unmatched link openers can make a Markdown
        // scan expensive even when the message is under the size limit.
        if(text.split('[',258).length>257) throw Error();
        const doc=protect(text),next=localFormat(doc);
        if(next===null) clues.push('常见排版标签疑似交错或不配对。');
        else if(next!==doc.text) {
            const closes=s=>s.match(/<\/[\w\u3400-\u9fff]+>/g)?.length??0;
            const delta=closes(next)-closes(doc.text);
            clues.push(delta>0?'正文排版标签可能缺少闭合。':delta<0?'可能有重复闭合的排版标签。':'正文有不规范或错配的排版标签。');
        } else clues.push('常见排版标签未见明显错配。');
        const stack=[];
        for(const c of doc.text.match(/[“”「」『』]/gu)??[]) {
            const pair='“「『'.indexOf(c);
            if(pair>=0) stack.push('”」』'[pair]);
            else if(stack.pop()!==c) {stack.push('?');break;}
        }
        if(stack.length) clues.push('中文引号可能不配对。');
    } catch {clues.push('含异常或复杂的保护块，无法确认正文标签是否完整。');}
    const fences=text.match(/^ {0,3}(?:\x60{3,}|~{3,})/gm);
    if(fences?.length%2) clues.push('代码围栏可能未闭合。');
    clues.push(stateTag.test(text)?'有状态栏标记线索。':'未见常见状态栏标记。');
    return clues.join('');
}

export function inspectReplies(ctx,ids,extensions) {
    const settings=own(ctx,'extensionSettings')??own(extensions,'extension_settings');
    const source=sources(settings);
    const scopes=source.off('regex')?'酒馆正则扩展已停用。':!source.helper?'未读取正则规则。':
        Object.keys(scopeNames).map(type=>attempt(()=>readScope(type,ctx,settings,source.helper))??
            {label:scopeNames[type],reason:'读取失败'});
    // TT display regex ignores system messages. The Helper may count them,
    // while EJS always uses the full zero-based distance from the last floor.
    const {chat}=ctx,depths=new Map(),first=Math.min(...ids);
    for(let i=chat.length-1,visible=0;i>=first;i--) {
        if(ids.includes(i)) depths.set(i,visible);
        if(!chat[i]?.is_system) visible++;
    }
    return ids.map(floor=>{
        const msg=chat[floor],raw=msg.mes,depth=chat.length-1-floor,visible=depths.get(floor);
        const long=raw.length>64000,text=long?'':raw;
        return {floor,body:long?'正文过长，跳过内容检查，仅核对开关与范围。':structure(text),
            helper:renderHints(source,depth,visible,text),regex:regexHints(scopes,visible),
            template:attempt(()=>templateHints(source,text,depth,msg,ctx,settings))??'提示词模板：未能核对。'};
    });
}

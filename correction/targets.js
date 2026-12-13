// TT's #number is the zero-based index in ctx.chat, not a count of role
// replies or mounted bubbles. Never silently fall back to the last message.
export const MAX_FLOORS=6;
export const MODES={
    format:['修格式','只修标签、引号、段落和 Markdown，原句不改。'],
    proofread:['纠错字','校对错别字、漏字和标点，不改语气。'],
    dialogue:['改对白','让人物说话自然，保留叙述和各自口吻。'],
    natural:['去套话','去掉机械感、空泛总结和不合场景的修辞。'],
    concise:['收紧节奏','删重复解释，保留事件顺序、线索和台词。'],
    custom:['按要求','只改你点名的地方，不代替角色续写。'],
};
export class FixError extends Error {}
export function insist(ok,text) {if(!ok) throw new FixError(text);}
export const labels=ids=>ids.map(i=>'#'+i).join('、');
export const roleReply=m=>Boolean(m && !m.is_user && !m.is_system && !m.is_hidden &&
    (!m.role || m.role==='assistant') && !m.extra?.isSmallSys && !['narrator','system','tool'].includes(m.extra?.type) &&
    !m.tool_call_id && !Array.isArray(m.tool_calls) && typeof m.mes==='string' && m.mes.trim());

const syntax='请填酒馆楼号，如 37、37,39、37-43、最新或最近3条。';
const tooMany='一次最多处理 '+MAX_FLOORS+' 条角色回复，请分批处理。';
const normalize=s=>s.normalize('NFKC').replace(/[—–−~至到]/g,'-').replace(/[、,，;；和及与]/g,',');
const digits='零一二三四五六七八九';
function decimal(s) {
    s=s.replaceAll('两','二').replaceAll('〇','零');
    if(!s.includes('十')) return [...s].map(d=>digits.indexOf(d)).join('');
    if(!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(s)) return '?';
    const [a,b]=s.split('十');
    return String((a?digits.indexOf(a):1)*10+(b?digits.indexOf(b):0));
}
const numbers=s=>s.replace(/[零〇一二两三四五六七八九十]+/g,decimal);
export function selectFloors(chat,value) {
    insist(Array.isArray(chat) && chat.length,'请先打开有角色回复的单聊。');
    insist(typeof value==='string' || Number.isSafeInteger(value),syntax);
    const s=numbers(normalize(String(value)).toLowerCase().replace(/\s+/g,''));
    const latest=/^(?:latest|(?:最新|最后|上)(?:1)?(?:条|楼|次)?(?:回复|回覆)?)$/.test(s);
    const recent=s.match(/^(?:last:|最近|最后|最新|近)(\d+)(?:条|次|楼)?(?:角色)?(?:回复)?$/);
    const ids=new Set(),skipped=[];
    const add=i=>{ids.add(i);insist(ids.size<=MAX_FLOORS,tooMany);};
    if(latest || recent) {
        const n=latest?1:Number(recent[1]);
        insist(n>0 && n<=MAX_FLOORS,tooMany);
        for(let i=chat.length-1;i>=0 && ids.size<n;i--) if(roleReply(chat[i])) add(i);
        insist(ids.size===n,'当前单聊没有足够的角色回复。');
    } else {
        for(const part of s.split(',')) {
            const span=part.match(/^(?:第)?#?(\d{1,8})楼?(?:-(?:第)?#?(\d{1,8})楼?)?$/);
            insist(span,syntax);
            const a=Number(span[1]),b=Number(span[2]??span[1]);
            insist(a<=b && b-a<60,'区间请从小到大填写，跨度不超过 60 楼。');
            insist(b<chat.length,'楼号超出当前单聊范围，最后一楼是 #'+(chat.length-1)+'。');
            for(let i=a;i<=b;i++) {
                if(roleReply(chat[i])) add(i);
                else {
                    insist(a!==b,'#'+i+' 不是可校正的角色回复。不会改玩家、系统、隐藏或工具消息。');
                    if(!skipped.includes(i)) skipped.push(i);
                }
            }
        }
    }
    insist(ids.size,'所选楼层没有可校正的角色回复。');
    return {ids:[...ids].sort((a,b)=>a-b),skipped};
}

export function options(chat,{floors,mode='format',instruction='',reference}) {
    insist(Object.hasOwn(MODES,mode),'请选择有效的校正类型。');
    insist(typeof instruction==='string' && instruction.length<=500 &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]|\{\{|<%/u.test(instruction),'校正要求请用不含脚本和宏的普通文字，最多 500 字。');
    instruction=instruction.trim();
    if(mode==='format' && /^(?:请)?(?:修|修复|修正|校正|整理|调整)(?:一下)?(?:回复)?格式[。.!！]?$/.test(instruction)) instruction='';
    insist(mode!=='custom' || instruction,'请说明具体要改哪里。');
    const picked=selectFloors(chat,floors);
    if(reference!==undefined) {
        insist(mode==='format' && Number.isSafeInteger(reference) && reference>=0 &&
            roleReply(chat[reference]) && !picked.ids.includes(reference),'请选另一条正常的角色回复作为格式参考。');
    }
    return {...picked,mode,instruction,reference};
}

// Compare the entire requested set, not just a subset chosen by the assistant.
// Resolve ranges exactly as in the UI, including the player/system skips.
function verifyTargets(s,chat,opts,undo,denied,checking=false) {
    const formats=new Set();
    const reference=(_,id)=>{formats.add(Number(id));return ' ';};
    // Keep a paragraph number or a reference out of the write set.
    let rest=numbers(s.replace(/一(?:下|点|遍|并|起|次性|样|批|致)/g,''))
        .replace(/(?:第)?\d+(?:段|句|行|字|处|列|章|页|个字|个标签)/g,' ')
        .replace(/(?:参考|对照|仿照|参照|根据|沿用|模仿|按照|按|照)着?(?:第)?#?(\d+)楼?/g,reference)
        .replace(/(?:用|修成|改成|改为|换成)(?:第)?#?(\d+)楼?(?:那样|一样)?的?(?:格式|排版|结构|样式|模板)/g,reference)
        .replace(/(?:第)?#?(\d+)楼?的?(?:作为|做|当|为|作)(?:模板|参考|范例|格式)/g,reference);
    if(formats.size || opts.reference!==undefined) insist(formats.size===1 && formats.has(opts.reference),denied);
    const set=new Set();
    const add=value=>{for(const i of selectFloors(chat,value).ids) set.add(i);};
    // "撤销上次校正" does not mean the last reply when we fixed an older message.
    if(undo) rest=rest.replace(/(?:上|最近|最后)1?次/g,' ');
    rest=rest.replace(/(?:最近|最新|最后|近)(\d+)(?:条|次|楼|个)/g,(_,n)=>{add('last:'+n);return ' ';})
        .replace(/(?:上|这)1?(?:条|楼)|末[条楼]|最新(?:的)?(?:角色)?(?:回复|楼层?)/g,()=>{add('latest');return ' ';});
    for(const group of rest.matchAll(/(?:第)?#?\d+楼?(?:[,-](?:第)?#?\d+楼?)*/g)) {
        const part=group[0];
        const before=rest.slice(0,group.index);
        if(checking && /(?:查|查查|看|检查|排查|诊断)(?:下)?$/.test(before)) {add(part);continue;}
        if(!/[第#楼]/.test(part) && !/(?:修|修复|改|校正|校对|整理|重写|优化|润色|撤销|回退)(?:下)?$/.test(before) &&
            !/^(?:修|改|校正|校对)/.test(rest.slice(group.index+part.length))) continue;
        add(part);
    }
    if(!set.size && !undo && /最新|最后|刚才|刚刚|(?:上|这)1?(?:次|个)/.test(rest)) add('latest');
    if(!set.size && undo) {
        insist(!/[\d#楼第]/.test(rest) && !formats.size,denied);
        return;
    }
    insist(opts.ids.length===set.size && opts.ids.every(i=>set.has(i)),denied);
}

const directRequest=text=>normalize(String(text))
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|\x60[^\x60]*\x60/g,'…').replace(/\s/g,'');

export function inspectionIntent(text,chat,opts) {
    const denied='请明确要检查的回复，例如“第 37 楼的状态栏为什么没显示”。只检查，不改写。';
    const s=directRequest(text);
    insist(s && !/(?:别|不要|不用|不可|暂不|先不|不许|禁止|不能|无需|不必|不)(?:再|去|调用工具)?(?:查|看|读|检查|排查|诊断|调用)|不要调用|示例|举例|假如|假设|如果我说/u.test(s) &&
        /(?:查|看|排查|诊断|分析|格式|排版|渲染|显示|状态栏|模板|正则|变量|前端|代码块|标签|样式|乱码|EJS)/iu.test(s),denied);
    verifyTargets(s,chat,opts,false,denied,true);
}

// An agent call is not by itself an instruction to overwrite a story. Check
// the actual user turn, without any appended branch or cross-session notes.
export function userIntent(text,action,chat,opts) {
    const denied='没有在本轮用户请求中核对到相同操作和楼号。请直接说“修第 37 楼的格式”或在导演里指定。';
    const s=directRequest(text);
    const protectedParts=s.replace(/(?:别|不要|不用|不许|不能|不)(?:改写|改变|改动|改|动|修改|碰)(?:正文|原文|字句|原句|剧情|内容|台词|人设|设定|对白|情节|变量|状态|结构|标签|格式|排版|其他|其它|别的|任何字)/g,'');
    insist(!/预览|确认后|先问|先给我看|待.{0,3}确认|先.{0,5}别|暂时不|还没决定|怎么修|怎样修|怎么改|怎样改|怎么撤销|(?:只|先)(?:给|说|讲).{0,40}(?:方案|建议|思路|方法)|[吗么][。！!]*$|[?？]$/.test(protectedParts),denied);
    insist(s && !/(?:别|不要|不用|不可|暂不|先不|不许|禁止|不能|无需|不必|不)(?:直接|真的|实际|再|立刻|马上|给我)?(?:改|修|动|写|执行|操作|提交|保存|校正|撤销|回退)|(?:只|先)(?:看|查|预览|给建议|出草稿|分析|检查)|(?:如何|怎么用|怎样用|能否|能不能|可不可以|有没有办法)|(?:草稿|不要落盘|只读|示例|举例|仅讨论|假如|假设|如果我说|不保存|不要调用)/u.test(protectedParts),denied);
    // A symptom, a question about fixing something or a request to diagnose
    // is not permission to modify the current swipe.
    insist(!/为什么|为啥|为何|怎么|怎样|哪里|哪儿|原因|是不是|是否|诊断|分析|看看|排查|检查|查(?=下|看|一|第|#|\d|最近|最新)|只看|只查|需要修|修过|修完|校正过|改过|修改记录|[?？]/u.test(protectedParts),denied);
    const undo=/(?:撤销|撤回|回退|回滚|还原|改回|恢复原)/u.test(s);
    if(action==='undo') {
        insist(undo && (/校正|校对|修复|原文|原稿|修的/.test(s) ||
            /^(?:请|帮我)?(?:撤销|撤回|回退|回滚)(?:刚才|上次|上一批)?(?:的)?(?:修改|改动)?[。！!]*$/.test(s)),denied);
        return verifyTargets(s,chat,opts,true,denied);
    }
    insist(!undo && /修(?!辞)|改|调整|补|纠|校正|校对|润色|优化|整理|重排|重写|精简|压缩|重新排版|排版一下|去掉|去除|去套话|去[掉除]?AI|替换|换成/iu.test(protectedParts),denied);
    if(opts.mode!=='format') {
        insist(!/格式|标签|排版/.test(protectedParts) &&
            !/(?:别|不|不要|不用|不能)(?:润色|改写|重写|(?:动|改|修改|碰)(?:正文|原文|原句|内容|字|文字))/.test(s),denied);
        insist(/口语|台词|对白|对话|说话|病句|错[别字词]|漏字|[校纠]对|润色|文[笔风]|重写|改写|套话|机械|自然|生硬|精简|重复|啰嗦|冗|删|用词|语气|表达|措辞|替换|换成|改[为成]|去.{0,3}AI|AI味|节奏|错漏|纠错|人设|视角|字句/iu.test(s),denied);
    }
    verifyTargets(s,chat,opts,false,denied);
}

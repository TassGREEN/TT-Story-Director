import {BRIDGE_TOOLS} from './bridge/contract.js';
import {div,el,flag,hint,heading,empty,time,text,btn,spread,row,appError} from './elements.js';

const names={sessions:'原生会话',tools:'扩展工具',extensions:'插件管理',frontendLogs:'前端日志',backendLogs:'后端日志',
    requests:'请求统计',worldInfo:'世界书',baibai:'柏宝书接口',director:'故事导演'};
const categories={tt_status:'环境',tt_logs:'错误',tt_events:'事件',tt_requests:'模型请求',tt_memory:'记忆'};
const sources={ui:'工作台',agent:'助手',codex:'Codex',tt:'酒馆',system:'系统'};
const actions={...Object.fromEntries(BRIDGE_TOOLS.map(t=>[t.name,t.title])),bridge_connected:'开启调试桥',bridge_disconnected:'关闭调试桥',
    bridge_read:'切换为只读',bridge_debug:'切换为调试',bridge_full:'切换为完整控制',
    workbench_ready:'工作台就绪',session_started:'启动助手任务',session_ended:'助手任务结束'};
const metric=(label,value)=>div('metric',text(label,'muted'),el('strong','',value??'—'));
const ms=value=>value==null?'—':(value/1000).toFixed(2)+' s';

function describe(name,data) {
    if(name==='tt_status') return div('stack',
        spread(el('h3','','运行环境'),flag(data.busy?'主聊天生成中':'主聊天空闲')),
        data.reloadRequired?div('notice','插件设置有更新，重开酒馆后生效。'):null,
        div('capability-grid',...Object.entries(data.capabilities).map(([key,on])=>
            div('capability',text(names[key]||key),flag(!on?'未检测到':key!=='director'?'可用':
                data.director.busy?'运行中':data.director.source==='standalone'?'复用独立版':data.director.loaded?'内置 · 已载入':'内置 · 按需加载',on?'green':'gold')))),
        hint('这里检查的是本页接口和运行标记。未检测到的项目也可能没有安装或仍在加载。'));
    if(name==='tt_memory')return div('stack',
        spread(el('h3','','当前单聊'),flag(data.available?'柏宝书可用':'柏宝书未连接',data.available?'green':'gold')),
        div('metrics',metric('总楼层',data.total),metric('可见消息',data.visible),metric('摘要节点',data.summaries),
            metric('缺少摘要',data.missing),metric('摘要字符',data.chars),metric('上次激活条目',data.activated)),
        data.note?div('notice',data.note):null,
        hint('统计整段单聊，最新回复可能尚未摘要。世界书显示本页上次激活的条目数，可能来自其他聊天。'));
    if(name==='tt_events')return div('stack',hint('最近 100 条，关闭酒馆后清空。不记录操作参数和聊天内容。'),
        data.events.length?div('records',...data.events.map(item=>spread(
            row(text(time(item.at),'mono muted'),flag(sources[item.source]||item.source),text(actions[item.name]||item.name,'event')),
            flag(({ok:'完成',error:'失败',start:'开始',cancelled:'取消'})[item.status],item.status==='error'?'red':item.status==='ok'?'green':'')))):empty('暂无记录'));
    if(name==='tt_requests')return div('stack',
        div('metrics',metric('近期请求',data.total),metric('失败',data.failed),metric('平均耗时',ms(data.averageMs))),
        data.total?div('records',...data.requests.map(r=>spread(
            row(text(time(r.at),'mono muted'),text(r.stream?'流式':'非流式')),row(text(ms(r.durationMs),'mono'),flag(r.ok?'成功':'失败',r.ok?'green':'red')))))
            :empty('暂无请求记录','只读取酒馆保留的请求索引。'),hint('仅统计最近 30 次请求的时间和状态，不读取模型输入输出。'));
    if(name==='tt_logs')return div('stack',
        data.unavailable.length?div('notice','部分日志源不可用：'+data.unavailable.map(k=>k==='frontend'?'前端':'后端').join('、')):null,
        data.groups.length?div('records',...data.groups.map(g=>spread(
            div('stack-tight',row(flag(g.source==='frontend'?'前端':'后端'),text(g.category),text('× '+g.count,'muted')),
                hint([g.plugin,g.file,g.line?'行 '+g.line:null,g.column?'列 '+g.column:null].filter(Boolean).join(' · ')||'未定位到脚本')),
            div('stack-tight',flag(g.level==='warn'?'警告':'错误',g.level==='warn'?'gold':'red'),text(time(g.at),'muted mono')))))
            :empty('未找到近期告警或错误'),hint('按异常类别、插件和位置归类，不展示原始日志。'));
}

export function reportsView(services,ui,initial='tt_status') {
    const result=div('stack');
    const tabs=div('report-tabs');
    const copy=btn('复制结果',()=>ui.copy(value),{symbol:'copy',cls:'small'});
    const use=btn('带到对话',()=>ui.prefill('请分析以下酒馆诊断结果，先不要修改设置：\n'+value),{symbol:'chat',cls:'small'});
    let currentName='',seq=0,value='';
    async function load(name) {
        const req=++seq;
        currentName=name;
        ui.selectReport(name);
        for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.name===name));
        copy.disabled=use.disabled=true;
        try {
            const data=await services.diagnostics.execute(name,{}, {source:'ui'});
            if (seq!==req) return;
            value=JSON.stringify({tool:name,...data},null,2);
            copy.disabled=use.disabled=false;
            result.replaceChildren(describe(name,data));
        } catch(e) {
            if (req===seq) result.replaceChildren(div('notice',appError(e)));
        }
    }
    for(const [name,label] of Object.entries(categories)) {
        const b=btn(label,()=>load(name));
        b.dataset.name=name;
        tabs.append(b);
    }
    void load(initial);
    return {
        node:div('stack',heading('运行诊断','直接读取本机状态，不调用模型。'),tabs,
            div('panel stack',result,div('actions',copy,use))),
        onEvent:()=>{if (currentName==='tt_events') void load(currentName);},
    };
}

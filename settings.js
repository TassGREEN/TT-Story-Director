import {CATALOG,VERSION,toolId} from './catalog.js';
import {BRIDGE_TOOLS, LABELS, MODES, permits} from './bridge/contract.js';
import {allowed,saveTools} from './profile.js';
import {div,el,row,spread,hint,flag,btn,text,empty,heading,icon} from './elements.js';

export async function settingsView(services,ui) {
    const {api}=services;
    const {profile}=await api.agent.sessions.profile.load();
    const registered=await services.tools;
    const available=registered.filter(t=>t.ok);
    const before=allowed(profile);
    const choices=new Set(before);
    const config=btn('打开原生助手',()=>{
        const toggle=document.querySelector('#advanced-formatting-button .drawer-toggle');
        if(!toggle) return ui.toast('找不到 A 抽屉，请检查「应用内助手」是否启用。',true);
        ui.hide();
        if(!document.querySelector('#AdvancedFormatting.openDrawer')) toggle.click();
    },{symbol:'chat'});
    const help=div('panel spread',
        div('stack',row(el('strong','','原生助手'),flag(profile?'已配置':'尚未配置',profile?'green':'gold')),
            hint('模型和预设沿用 A 抽屉。这里的工具选择对所有助手对话生效，下一次发送时使用。')),config);
    const header=heading('助手设置','每个工具都可以单独授权。');
    if(!profile) return div('stack',header,help,empty('先选一个助手模型','进入 A 抽屉选择模型并保存，然后回到这里刷新。'));
    const checks=[];
    const save=btn('保存工具选择',async()=>{
        if (save.disabled) return;
        save.disabled=true;
        const ids=[...choices];
        const review=ids.some(id=>registered.find(item=>item.id===id)?.confirm);
        const yes=await ui.modal.ask({
            title:'更新共享的助手配置？',yes:'确认保存',
            body:div('stack',hint('所有原生助手会话将共用所选的 '+ids.length+' 个砚台工具。保留原有的模型、指令和其他工具。'),
                review?hint('查看含名称的目录、切换角色和更改设置仍须在本机逐次确认。'):null,
                hint('这里的确认仅针对工作台工具，不会改变原生助手的脚本执行、界面操作等其他权限。'))});
        try {
            if(!yes) return;
            const latest=await saveTools(api,before,ids,registered);
            ui.saved(latest);
            ui.toast('助手工具已保存');
            ui.go('settings');
        } catch {ui.toast('保存结果未确认。请刷新并检查原生助手的工具设置。',true);}
        finally {save.disabled=false;}
    },{cls:'primary'});
    function update() {
        for(const [node,id] of checks) node.checked=choices.has(id);
        save.disabled=Boolean(before.length===choices.size && before.every(id=>choices.has(id)));
    }
    const read=btn('选用只读工具',()=>{
        choices.clear();
        for(const item of available) if(!item.write) choices.add(item.id);
        update();
    });
    const groups=new Map();
    for(const t of CATALOG) {
        const id=toolId(t.name);
        const check=el('input');
        check.type='checkbox';
        check.disabled=!available.some(o=>o.id===id) && !choices.has(id);
        check.onchange=()=>{if(check.checked)choices.add(id);else choices.delete(id);update();};
        checks.push([check,id]);
        const group=t.section??'诊断与插件';
        if(!groups.has(group)) groups.set(group,[]);
        groups.get(group).push(el('label','tool-option',check,div('',row(el('strong','',t.title),
            check.disabled?flag('未注册','red'):t.write?flag('逐次确认','gold'):t.confirm?flag('预览确认','gold'):null),
            hint(t.description))));
    }
    update();
    return div('stack',header,help,div('panel stack',
        spread(el('h3','','工作台工具'),flag(available.length+' / '+CATALOG.length+' 可用')),
        hint('在助手里直接说需求，例如“看看我收藏了哪些角色”或“把字号调到 110%，减少动画”。只读工具不改设置，目录名称仍需预览确认。'),
        ...Array.from(groups,([title,items])=>div('stack',el('h4','',title),div('tool-grid',...items))),
        spread(read,save)));
}
export function bridgeView(services,ui) {
    const enabled=services.bridgeEnabled;
    const mode=services.bridgeMode;
    const remembered=services.rememberedMode;
    const {status,message}=services.bridgeState;
    const details={
        read:'查看插件、事件、异常分类、请求耗时与摘要数量，不看正文。',
        debug:'另可查资源数量和显示开关、调插件、看日志片段及测试模型。',
        full:'还可查目录、切角色和预设、挂载世界书、调外观，或读写单聊、运行诊断脚本和指定接口。',
    };
    const explain=next=>div('stack',hint(details.read),
        permits(next,'debug')?hint(details.debug):null,next==='full'?hint(details.full):null,
        next!=='read'?hint('查看具体名称、正文或日志片段，修改设置或请求模型等仍需逐次确认。模型请求可能产生费用。'):null,
        hint('本机会记住开关和权限档位，重开 TT 后自动沿用。'));
    const problem=(e,message)=>ui.toast(e?.name==='PreferenceError'?e.message:message,true);
    const change=btn(enabled?'关闭调试桥':'开启本机调试桥',async()=>{
        if(!enabled && !await ui.modal.ask({
            title:'以「'+LABELS[remembered]+'」开启本机调试桥？',yes:'确认开启',
            danger:remembered!=='read',body:explain(remembered),
        })) return;
        if(enabled!==services.bridgeEnabled || (!enabled && remembered!==services.rememberedMode)) return;
        try {services.setBridge(!enabled);} catch(e) {problem(e,'未能更改本机调试桥状态。');}
    },{cls:enabled?'':'primary',symbol:'link'});
    async function select(next) {
        if(mode===next) return;
        if(!permits(mode,next) && !await ui.modal.ask({
            title:'切换到「'+LABELS[next]+'」？',yes:'确认并记住',danger:true,body:explain(next),
        })) return;
        if(enabled!==services.bridgeEnabled || mode!==services.bridgeMode) return;
        try {services.setBridgeMode(next);} catch(e) {problem(e,'请在正在接收请求的酒馆窗口调整权限。');}
    }
    const choices=MODES.map(next=>{
        const choice=btn(LABELS[next],()=>select(next),{cls:'bridge-choice'});
        choice.setAttribute('aria-pressed',String(next===mode));
        choice.disabled=!enabled || !services.receiving;
        choice.replaceChildren(spread(el('strong','',LABELS[next]),next===mode?icon('check'):null),hint(details[next]));
        return choice;
    });
    const tools=BRIDGE_TOOLS.filter(t=>permits(mode,t.mode));
    const capabilities=tools.map(t=>div('capability',div('stack-tight',el('strong','',t.title),text(t.name,'mono muted')),
        t.confirm?flag('逐次确认','gold'):icon('check')));
    return div('stack',
        heading('Codex 调试桥','本机直连，不经过内置助手。开关和权限档位自动保存，重开 TT 后沿用。'),
        div('panel stack',spread(row(div('round-icon',icon('link')),
            div('stack-tight',el('h3','',enabled?'已开启 · '+LABELS[mode]:'本机调试桥已关闭'),
                hint(enabled?message:'重启后仍关闭。下次手动开启时使用「'+LABELS[remembered]+'」。'))),
            flag(({off:'关闭',waiting:'等待请求',working:'处理中',success:'已响应',error:'需检查'})[status]||'未连接',status==='error'?'red':enabled?'green':'')),
            div('bridge-choices',...choices),spread(hint(enabled?'切回只读会撤销额外权限并记住选择。已提交的操作不会回滚。':'开启后可更改权限档位。'),change)),
        enabled?div('panel stack',spread(el('h3','','当前授权'),flag(tools.length+' 项 · '+LABELS[mode],mode==='read'?'green':'gold')),
            div('capability-grid',...capabilities),
            hint('工具调用记录见「诊断 → 事件」。脚本只支持诊断指令，不执行任意 JavaScript。')):null,
        div('panel stack-tight',el('h3','','连接方式'),
            hint('在这台电脑的 Codex 新会话中说：“用砚台检查 TT 当前状态”。工作台无需一直打开，酒馆需保持运行。'),
            hint('更换设备后需单独注册随附的 MCP 服务。服务名 tt_workbench · v'+VERSION)));
}

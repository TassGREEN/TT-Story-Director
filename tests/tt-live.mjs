// Explicit, opt-in smoke test of a running TT via a fresh stdio MCP client.
// No clicks, screenshots, model calls, approval requests or permission changes.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {basename,isAbsolute} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {CATALOG,ID,LEGACY_ID,VERSION} from '../catalog.js';
import {BRIDGE_TOOLS,MODES,permits} from '../bridge/contract.js';
import {installed} from '../bridge/transport.mjs';

function check(ok) {
    if(!ok) throw Error('check failed');
}

let step='启动';
async function verify(dir,requireShared,requireMemory,requireCorrection,requireInspection,requirePlugins) {
    check(dir && isAbsolute(dir));
    const child=spawn(process.execPath,[fileURLToPath(new URL('../bridge/server.mjs',import.meta.url)),'--dir',dir],
        {stdio:['pipe','pipe','ignore'],windowsHide:true});
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const done=once(child,'exit').catch(()=>[-1]);
    const timer=setTimeout(()=>child.stdin.end(),45000);
    let seq=0;
    async function call(method,params) {
        step=params?.name??method;
        const id=++seq;
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
        const reply=JSON.parse((await lines.next()).value);
        check(reply.id===id && reply.result && !reply.result.isError);
        return reply.result;
    }
    async function read(name,args={}) {
        const tool=BRIDGE_TOOLS.find(t=>t.name===name);
        check(tool && !tool.confirm && !tool.write);
        return (await call('tools/call',{name,arguments:args})).structuredContent;
    }
    try {
        const hello=await call('initialize',{protocolVersion:'2025-11-25',capabilities:{},
            clientInfo:{name:'tt-workbench-check',version:VERSION}});
        check(hello.serverInfo.version===VERSION);
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
        const {tools}=await call('tools/list',{});
        check(tools.length===BRIDGE_TOOLS.length && BRIDGE_TOOLS.every(t=>tools.some(item=>item.name===t.name)));
        check(CATALOG.filter(t=>t.sessionOnly).every(t=>!tools.some(item=>item.name===t.name)));
        const status=await read('tt_status');
        const mode=status.bridgeMode;
        check(status.version===VERSION && MODES.includes(mode) && status.rememberedMode===mode);
        const granted=BRIDGE_TOOLS.filter(t=>permits(mode,t.mode));
        check(granted.length===status.availableTools.length && granted.every(t=>status.availableTools.includes(t.name)));
        const plugin=await read('tt_inspect',{id:basename(dir)===LEGACY_ID.split('/').at(-1)?LEGACY_ID:ID});
        check(plugin.enabled && plugin.entry && plugin.marker && plugin.version===VERSION && !plugin.issues.length);
        const report={version:VERSION,mode,discovered:tools.length,granted:granted.length,builtin:status.director.source==='builtin'};
        if(requirePlugins) {
            report.formatSources={};
            for (const [name,folder] of [['helper','JS-Slash-Runner'],['template','ST-Prompt-Template']]) {
                const state=await read('tt_inspect',{id:'third-party/'+folder});
                report.formatSources[name]=Boolean(state.enabled && state.entry && state.marker && !state.issues.length);
            }
        }
        if(permits(mode,'debug')) {
            const {session,connection,restartReady,assistantAccess,correctionAccess,inspectionAccess}=await read('tt_workspace');
            check(session.registered===CATALOG.length && !session.failed.length);
            report.registered=session.registered;
            report.restartReady=typeof restartReady==='boolean'?restartReady:null;
            report.correctionAccess=typeof correctionAccess==='boolean'?correctionAccess:null;
            report.inspectionAccess=typeof inspectionAccess==='boolean'?inspectionAccess:null;
            if(assistantAccess) report.assistantAccess=Object.fromEntries(['storage','summaries','originals','automatic'].map(k=>{
                check(typeof assistantAccess[k]==='boolean');
                return [k,assistantAccess[k]];
            }));
            report.connection=connection?Object.fromEntries(['shared','profileConfigured','connectionStored',
                'bindingResolved','directorReady','canSelect','nativeSettingsAvailable'].map(k=>{
                check(typeof connection[k]==='boolean');
                return [k,connection[k]];
            })):null;
            const {events}=await read('tt_events');
            check(events.some(e=>e.source==='codex' && e.name==='tt_workspace' && e.status==='ok'));
        }
        console.log(JSON.stringify(report));
        step='共用连接（需调试或完整控制档、已配置助手及内置导演）';
        if(requireShared) check(report.builtin && report.connection && Object.values(report.connection).every(Boolean));
        step='助手跨会话权限与自动摘要（不读取笔记或会话正文）';
        if(requireMemory) check(report.assistantAccess && Object.values(report.assistantAccess).every(Boolean));
        step='按楼校正授权（仅读权限，不读取角色聊天或调用工具）';
        if(requireCorrection) check(report.correctionAccess===true);
        step='按楼排查授权（不读取角色聊天或调用工具）';
        if(requireInspection) check(report.inspectionAccess===true);
        step='酒馆助手与提示词模板接口（仅检查加载标记和接口存在性）';
        if(requirePlugins) check(Object.values(report.formatSources).every(Boolean));
    } finally {
        clearTimeout(timer);
        child.stdin.end();
        check((await done)[0]===0);
    }
}

try {
    const args=process.argv.slice(2);
    const flags=['shared','memory','correction','inspection','format-plugins'].map(name=>{
        const i=args.indexOf('--require-'+name);
        if(i>=0) args.splice(i,1);
        return i>=0;
    });
    check(!args.length || (args.length===2 && args[0]==='--dir'));
    await verify(args[1]??installed,...flags);
} catch {
    console.error('实机只读验收未通过：'+step+'。请检查 TT、版本、安装目录和现有调试桥权限。');
    process.exitCode=1;
}

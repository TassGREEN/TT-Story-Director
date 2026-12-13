import { createInterface } from 'node:readline';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../catalog.js';
import { BRIDGE_TOOLS, LABELS, checkBridgeTool } from './contract.js';
import { exchange, installed, describe, BridgeError } from './transport.mjs';

const legacy=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const modern='2026-07-28';
const info={serverInfo:{name:'tt-workbench',version:VERSION},capabilities:{tools:{}}};
const tools=BRIDGE_TOOLS.map(({name,title,description,inputSchema,mode,write,confirm})=>({
    name,title,inputSchema,
    description:(mode==='read'?'':'【需 TT '+LABELS[mode]+(confirm?' · 逐次确认':'')+'】')+description+
        (name==='tt_status'?'查看 bridgeMode、rememberedMode、availableTools、bridgeBusy、director 和 lastJob 可核对授权、导演与任务状态。':''),
    annotations:{readOnlyHint:!write,destructiveHint:write,idempotentHint:!write,
        openWorldHint:['tt_test_generation','tt_chat_send'].includes(name)},
}));

// Newline-delimited JSON-RPC on stdio. The MCP process itself binds no port.
// Cancellation must be handled while tools/call is still waiting on the page.
export function serve(dir,{input=process.stdin,output=process.stdout}={}) {
    const pending=new Map();
    let closed=false;
    const lines=createInterface({input,crlfDelay:Infinity});
    const send=(id,body)=>{
        if (!closed && !output.destroyed) output.write(JSON.stringify({jsonrpc:'2.0',id,...body})+'\n');
    };
    const error=(id,code,message)=>send(id,{error:{code,message}});
    const close=()=>{
        if (closed) return;
        closed=true;
        for (const task of pending.values()) task.abort();
        lines.close();
    };
    lines.on('close',close);
    input.on('error',close);
    output.on('error',close);
    lines.on('line',line=>{
        if (!line.trim()) return;
        let request;
        try {request=JSON.parse(line);} catch {return error(null,-32700,'Parse error');}
        if (request?.jsonrpc!=='2.0'||typeof request.method!=='string')return error(null,-32600,'Invalid request');
        const {id,method,params={}}=request;
        if (id===undefined) {
            if (method==='notifications/cancelled') pending.get(params?.requestId)?.abort();
            return;
        }
        if (typeof id!=='string' && !Number.isSafeInteger(id))return error(null,-32600,'Invalid request id');
        if (pending.has(id))return error(id,-32600,'Duplicate request id');
        const complete=method==='server/discover' || params?._meta?.['io.modelcontextprotocol/protocolVersion']===modern;
        const reply=result=>send(id,{result:complete?{resultType:'complete',...result}:result});
        switch(method) {
            case 'initialize':
                return reply({...info,protocolVersion:legacy.includes(params?.protocolVersion)?params.protocolVersion:legacy[0]});
            case 'server/discover':
                return reply({...info,supportedVersions:[modern,...legacy],ttlMs:0,cacheScope:'private'});
            case 'ping': return reply({});
            case 'tools/list': return reply({tools});
            case 'tools/call': break;
            default:return error(id,-32601,'Method not found');
        }
        const name=params?.name,args=params?.arguments===undefined?{}:params.arguments;
        try {checkBridgeTool(name,args,'full');} catch {return error(id,-32602,'不支持的工作台工具、脚本指令或参数。');}
        if (pending.size>=12)return error(id,-32000,'等待中的本机检查过多。');
        const controller=new AbortController();
        pending.set(id,controller);
        void exchange(dir,name,args,{signal:controller.signal}).then(
            data=>{
                if (controller.signal.aborted) return;
                const result={content:[{type:'text',text:JSON.stringify(data??null)}]};
                if(data && typeof data==='object' && !Array.isArray(data))result.structuredContent=data;
                reply(result);
            },
            e=>{
                if (!controller.signal.aborted) reply({isError:true,content:[{type:'text',text:describe(e)}]});
            },
        ).finally(()=>pending.delete(id));
    });
    return close;
}

async function main(argv) {
    let dir=installed,name,args={},test=false;
    for (let i=0;i<argv.length;i++) {
        switch(argv[i]) {
            case '--dir':dir=argv[++i];if(!dir||!isAbsolute(dir))throw new BridgeError('--dir 需要插件目录的绝对路径。');break;
            case '--call':name=argv[++i];if(!name)throw new BridgeError('缺少工具名称。');break;
            case '--id':args.id=argv[++i];break;
            case '--self-test':test=true;break;
            default:throw new BridgeError('用法：node bridge/server.mjs [--dir 插件绝对路径] [--self-test | --call tt_status | --call tt_inspect --id third-party/TT-Workbench]');
        }
    }
    if(test) {
        const {selfTest}=await import('./self-test.mjs');
        await selfTest();
        console.log('通过：临时本机连接、只读调用与票据回收。未连接实际 TT。');
    } else if(name) {
        const value=await exchange(dir,name,args);
        console.log(JSON.stringify(value,null,2));
    } else {
        const close=serve(dir);
        const stop=()=>{close();process.stdin.pause();};
        process.once('SIGINT',stop);
        process.once('SIGTERM',stop);
    }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    try { await main(process.argv.slice(2)); }
    catch(error) { console.error(describe(error));process.exitCode=1; }
}

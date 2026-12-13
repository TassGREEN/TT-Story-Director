import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMIT_MS, checkBridgeTool, errors } from './contract.js';

const origins=new Set(['https://tauri.localhost','http://tauri.localhost']);
const random=()=>randomBytes(24).toString('hex');
const failure=message=>new BridgeError(message);
export class BridgeError extends Error {}
export const describe=error=>error instanceof BridgeError?error.message:'本机桥不可用，请检查 TT-Workbench 的安装目录和访问权限。';
// TT updates a Git installation in place; a renamed repository doesn't rename
// the installed folder. Never pick the old standalone director or scan profiles.
export function defaultInstallation(appData) {
    if(!appData) return '';
    const root=join(appData,'com.tauritavern.client','data','default-user','extensions');
    const primary=join(root,'TT-Workbench'),legacy=join(root,'TT-Story-Director');
    const hasBridge=dir=>existsSync(join(dir,'bridge','client.js'));
    return !hasBridge(primary) && hasBridge(legacy) && existsSync(join(legacy,'director-dock.js'))
        ? legacy : primary;
}
export const installed=defaultInstallation(process.env.APPDATA);

function publish(file,data) {
    const tmp=file+'.'+random()+'.tmp';
    writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
    try { renameSync(tmp,file); }
    catch (error) { unlinkSync(tmp);throw error; }
}

// A unique owner filename means two independent Codex processes recovering
// the same dead owner cannot remove one another's lock. A live PID is never killed.
function recover(dir) {
    try {
        const stat=lstatSync(dir);
        if (!stat.isDirectory()) return;
        const files=readdirSync(dir);
        if (!files.length && Date.now()-stat.mtimeMs>1500) return rmdirSync(dir);
        const match=files.length===1 && /^(\d+)-[a-f0-9]{48}$/.exec(files[0]);
        if (!match) return;
        // Windows may reuse a crashed process's PID. An exchange expires in
        // at most LIMIT_MS; leave headroom for acquiring the port as well.
        if (Date.now()-stat.mtimeMs<LIMIT_MS+30000) {
            try { process.kill(Number(match[1]),0);return; }
            catch (err) { if(err.code!=='ESRCH') return; }
        }
        unlinkSync(join(dir,files[0]));
        rmdirSync(dir);
    } catch { /* Another process already cleaned it, or it is not ours. */ }
}
async function lock(file,signal) {
    const dir=file+'.lock',owner=join(dir,process.pid+'-'+random());
    const deadline=Date.now()+12000;
    while (true) {
        signal.throwIfAborted();
        try { mkdirSync(dir,{mode:0o700}); break; }
        catch (error) {
            if(error.code!=='EEXIST') throw error;
            if(Date.now()>=deadline) throw failure('其他本机检查尚未结束，请稍后再试。');
            recover(dir);
            await sleep(80,null,{signal});
        }
    }
    try { writeFileSync(owner,'',{flag:'wx'}); }
    catch (error) { rmdirSync(dir);throw error; }
    return {owns:()=>existsSync(owner),release:()=>{unlinkSync(owner);rmdirSync(dir);}};
}

export async function exchange(dir,name,args={},options={}) {
    let tool;
    try {tool=checkBridgeTool(name,args,'full');} catch {throw failure(errors.invalid);}
    const elevated=tool.mode!=='read';
    const {signal=new AbortController().signal,timeoutMs=tool.confirm?LIMIT_MS:11000}=options;
    if(!Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>(elevated?LIMIT_MS:20000)) throw failure('连接时间范围无效。');
    if(!isAbsolute(dir) || !existsSync(join(dir,'bridge','client.js'))) throw failure('未找到 TT-Workbench。请核对安装目录或用 --dir 指定插件目录的绝对路径。');
    const file=join(dir,'runtime.link.json');
    if (existsSync(file) && !lstatSync(file).isFile()) throw failure('连接标记必须是普通文件。');
    const lease=await lock(file,signal);
    const key=random(),proof=random();
    let timer,pickup,port,until,claimed=false,settled=false,published=false;
    const done=Promise.withResolvers();
    const abort=()=>done.reject(failure('本机检查已取消。'));
    const server=createServer({requestTimeout:5000,headersTimeout:4000,maxHeaderSize:8192}, async(req,res)=>{
        const end=(status,result)=>{
            res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'});
            res.end(result===undefined?'':JSON.stringify(result));
        };
        const origin=req.headers.origin;
        if (!origins.has(origin) || req.headers.host!=='127.0.0.1:'+port ||
            !['/take','/done'].includes(req.url)) return end(403);
        res.setHeader('Access-Control-Allow-Origin',origin);
        if (req.method==='OPTIONS') {
            res.setHeader('Access-Control-Allow-Methods','POST');
            res.setHeader('Access-Control-Allow-Headers','content-type');
            res.setHeader('Access-Control-Allow-Private-Network','true');
            return end(204);
        }
        if(req.method!=='POST')return end(405);
        const chunks=[],limit=req.url==='/take'?1024:512000;
        let data,bytes=0;
        try {
            for await (const chunk of req) {
                if ((bytes+=chunk.length)>limit) return end(413);
                chunks.push(chunk);
            }
            data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch { return end(400); }
        if (data?.key!==key || signal.aborted || Date.now()>=until) return end(403);
        if (req.url==='/take') {
            if(claimed) return end(409);
            claimed=true;
            clearTimeout(pickup);
            return end(200,{proof,name,args});
        }
        if(!claimed || settled || data.proof!==proof || typeof data.payload?.ok!=='boolean')return end(403);
        settled=true;
        res.once('finish',()=>done.resolve(data.payload));
        end(200,{accepted:true});
    });
    server.maxConnections=6;
    try {
        signal.throwIfAborted();
        await new Promise((resolve,reject)=>{
            server.once('error',reject);
            server.listen(0,'127.0.0.1',resolve);
        });
        signal.throwIfAborted();
        port=server.address().port;
        if (!lease.owns()) throw failure('本机连接已被接替。');
        until=Date.now()+timeoutMs;
        // v1 windows must never claim a control request. No arguments, mode,
        // log lines or chat text are written to the handoff file.
        publish(file,{v:elevated?2:1,key,proof,port,until});
        published=true;
        const offline='未收到工作台响应。请在 TT 开启「砚台 · TT 工作台」的本机调试桥；升级后请重新打开 TT，并核对 --dir。';
        if(timeoutMs>11000) pickup=setTimeout(()=>done.reject(failure(offline)),11000);
        timer=setTimeout(()=>done.reject(failure(!claimed?offline:tool.write?errors.unknown:
            'TT 已接收请求，但未及时回复。请确认调试桥仍在运行。')),timeoutMs);
        signal.addEventListener('abort',abort,{once:true});
        const payload=await done.promise;
        if (!payload.ok) throw failure(typeof payload.code==='string' && Object.hasOwn(errors,payload.code)
            ? errors[payload.code] : tool.write?errors.unknown:errors.failed);
        return payload.data;
    } finally {
        signal.removeEventListener('abort',abort);
        clearTimeout(timer);
        clearTimeout(pickup);
        server.close();
        server.closeAllConnections();
        if (lease.owns()) {
            try {if(published) publish(file,{});} finally {lease.release();}
        }
    }
}

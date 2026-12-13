import {ID,LEGACY_ID,VERSION} from './catalog.js';
import {deferToPrimary,isWorkbench,ownId} from './diagnostics-plugins.js';

// TT owns the Git checkout. Never guess a folder from a display name, install
// a second copy, switch branches, or send the returned remote URL to a client.
const official=/^https:\/\/github\.com\/TassGREEN\/TT-(?:Workbench|Story-Director)(?:\.git)?\/?$/i;
const oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const shortOid=/^[a-f0-9]{7,40}$/i;
class UpdateNotice extends Error {}
const stop=message=>{throw new UpdateNotice(message);};

function target(extensions,id) {
    if(![ID,LEGACY_ID].some(key=>key.toLowerCase()===id.toLowerCase()) || deferToPrimary(extensions,id))
        stop('无法确认当前砚台的安装目录，请使用酒馆扩展管理器。');
    const found=extensions.findExtension?.(id),scope=extensions.extensionTypes?.[id];
    const manifest=extensions.getExtensionManifest?.(id);
    if(found?.name!==id || !found.enabled || !isWorkbench(manifest) || manifest.version!==VERSION ||
        !['local','global'].includes(scope)) stop('当前砚台的安装信息不一致，请先刷新酒馆。');
    return {extensionName:id,global:scope==='global'};
}

function version(data) {
    if(data?.remoteUrl==='' && data.currentCommitHash==='')
        stop('没有 Git 更新来源。请用酒馆从 GitHub 安装砚台，或手动更新 ZIP 版。');
    if(typeof data?.remoteUrl!=='string' || !official.test(data.remoteUrl) || data.currentBranchName!=='main')
        stop('快捷更新只支持砚台的 GitHub main 分支。其他来源请用酒馆扩展管理器。');
    if(typeof data.currentCommitHash!=='string' || !oid.test(data.currentCommitHash) || typeof data.isUpToDate!=='boolean')
        stop('酒馆未返回有效的 Git 版本信息，请稍后重新检查。');
    return data.currentCommitHash.toLowerCase();
}

async function flushState() {
    const {flushLifecycleState}=await import('/tauri/main/services/lifecycle/lifecycle-flush-service.js');
    await flushLifecycleState('tt-workbench:update');
}

// One operation per page, not per settings view. A native update can finish
// after navigation; keep its receipt, but never reload under a different view.
export function createUpdater({extensions,tt,ready,id=ownId,request=fetch,
    admin=async()=>(await import('/scripts/user.js')).isAdmin(),
    flush=flushState,reload=()=>window.location.reload()}) {
    const listeners=new Set();
    let busy=false,installed='',unconfirmed='',state={phase:'idle',message:''};
    const show=(phase,message)=>{
        state={phase,message};
        for(const draw of listeners) draw(state);
    };
    async function post(action,body) {
        const options={method:'POST',headers:tt.getRequestHeaders(),body:JSON.stringify(body)};
        // A timeout on a read must never turn a native write into a fake cancel.
        if(action==='version') options.signal=AbortSignal.timeout(30000);
        const response=await request('/api/extensions/'+action,options);
        if(response.status===409) stop('酒馆正在同步或更新扩展，请等它完成后再试。');
        if(response.status===403) stop('酒馆未允许管理此扩展，请检查权限。');
        if(!response.ok) throw Error();
        return response.json();
    }
    async function safe(active) {
        try {return active() && await ready()===true && active();}
        catch {return false;}
    }
    async function refresh(active) {
        const pending=reason=>show('pending','已更新至 '+installed+'。'+reason);
        const hold=()=>pending(active()?'请先处理草稿、保存设置或等待任务结束，再刷新页面。':'请在设置中刷新页面以生效。');
        if(!await safe(active)) return hold();
        show('saving','正在保存酒馆状态…');
        try {await flush();}
        catch {return pending('酒馆未确认保存，请核对后再刷新。');}
        if(!await safe(active)) return hold();
        show('refreshing','正在刷新酒馆…');
        try {reload();}
        catch {return pending('未能自动刷新，请手动刷新酒馆。');}
    }
    async function run(apply,active) {
        if(busy || !active()) return;
        busy=true;
        let submitted='';
        try {
            if(installed) {
                if(apply) await refresh(active);
                return;
            }
            show('checking','正在检查 GitHub · main…');
            const body=target(extensions,id);
            if(body.global && !await admin()) stop('全局安装需要管理员权限。');
            const data=await post('version',body);
            const before=version(data),hash=before.slice(0,7);
            // A lost response does not prove that the disk write failed.
            // Reconcile on the next user check without issuing another write.
            if(unconfirmed && unconfirmed!==before) {
                installed=hash;
                return show('pending','检测到已安装的提交变为 '+hash+'，请刷新页面。');
            }
            unconfirmed='';
            if(data.isUpToDate) return show('latest','已是最新 · '+hash);
            if(!apply || !active()) return show('available','有可用更新 · 当前 '+hash);
            if(body.global && !await admin()) stop('全局安装需要管理员权限。');
            if(!await safe(active)) stop('有可用更新。请先处理草稿、保存设置或等待任务结束，再点更新。');
            if(!active() || target(extensions,id).global!==body.global)
                stop('安装位置或当前页面已变化，未提交更新。');
            show('updating','正在拉取砚台，请勿关闭酒馆…');
            submitted=before;
            const result=await post('update',body);
            if(typeof result?.isUpToDate!=='boolean' || typeof result.shortCommitHash!=='string' ||
                !shortOid.test(result.shortCommitHash)) throw Error();
            const next=result.shortCommitHash.toLowerCase();
            if(result.isUpToDate) return show('latest','已是最新 · '+next.slice(0,7));
            if(before.startsWith(next)) throw Error();
            installed=next.slice(0,7);
            await refresh(active);
        } catch(error) {
            if(submitted && !(error instanceof UpdateNotice)) unconfirmed=submitted;
            show('error',error instanceof UpdateNotice?error.message:submitted?
                '未能确认更新结果。请先在酒馆扩展管理器核对版本，不要重复拉取。':
                '检查失败。请确认 GitHub 可访问，或在酒馆扩展管理器核对来源。');
        } finally {
            busy=false;
            for(const draw of listeners) draw(state);
        }
    }
    return {
        run,get busy(){return busy;},get installed(){return installed;},
        subscribe(draw){listeners.add(draw);draw(state);return ()=>listeners.delete(draw);},
    };
}

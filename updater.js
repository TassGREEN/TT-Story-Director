// Reuse the native TT extension manager; no custom Git downloader or file writes.
export const VERSION='1.6.0';

export function ownExtensionName(modulePath) {
    const match=/^\/scripts\/extensions\/third-party\/([^/]+)\/index\.js$/.exec(modulePath);
    if (!match) throw Error('无法识别本插件的安装目录，请从 TT 扩展管理器检查更新。');
    const folder=decodeURIComponent(match[1]);
    if (!folder || folder==='.' || folder==='..' || /[/\\\x00-\x1f]/.test(folder))
        throw Error('插件安装目录无效。');
    return 'third-party/'+folder;
}

// Only request public metadata from this project's actual upstream and selected ref.
// Never forward TT request headers, API keys or cookies to the remote manifest.
export function remoteManifestUrl(remoteUrl,ref) {
    if (typeof remoteUrl!=='string' ||
        !/^https:\/\/github\.com\/TassGREEN\/TT-Story-Director(?:\.git)?\/?$/i.test(remoteUrl) ||
        typeof ref!=='string' || !ref || ref.length>255 ||
        /[\x00-\x20\x7f\\?#]/.test(ref) ||
        ref.split('/').some(p=>!p||p==='.'||p==='..')) return '';
    return 'https://raw.githubusercontent.com/TassGREEN/TT-Story-Director/'+encodeURIComponent(ref)+'/manifest.json';
}

export function manifestVersion(data) {
    const version=data?.version;
    return typeof version==='string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) && version.length<=64
        ? version : '';
}

export function versionDisplay({loaded,installed='',remote='',upToDate=null,downloaded=false}) {
    if (downloaded || (installed && installed!==loaded))
        return {state:'downloaded',text:(installed?'v'+installed+' · ':'')+'已安装 · 待刷新'};
    if (upToDate===false)
        return {state:'available',text:remote && remote!==loaded?'v'+remote+' 可更新':remote?'v'+remote+' 有新提交':'有更新 · 版本号未知'};
    if (upToDate===true)
        return {state:'current',text:installed?'已是最新':'本地提交已是最新'};
    return {state:'idle',text:'未检查'};
}

export function createUpdater({modulePath,getHeaders,fetchImpl=(...args)=>globalThis.fetch(...args)}) {
    // Optional metadata must never block the native update flow. Bound network
    // time independently of the user's cancellable check.
    async function readManifest(path,signal) {
        signal?.throwIfAborted();
        const timeout=new AbortController();
        const cancel=()=>timeout.abort();
        signal?.addEventListener('abort',cancel,{once:true});
        if (signal?.aborted) cancel();
        const timer=setTimeout(cancel,6000);
        try {
            const response=await fetchImpl(path,{method:'GET',cache:'no-store',credentials:'omit',signal:timeout.signal});
            if (!response.ok) return '';
            const data=await response.json();
            return manifestVersion(data);
        } catch {return '';}
        finally {clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
    }

    async function installedVersion(signal) {
        const name=ownExtensionName(modulePath);
        return readManifest('/scripts/extensions/'+name.split('/').map(encodeURIComponent).join('/')+'/manifest.json',signal);
    }

    async function remoteVersion(remoteUrl,ref,signal) {
        const path=remoteManifestUrl(remoteUrl,ref);
        if (!path) return '';
        let version=await readManifest(path,signal);
        signal?.throwIfAborted();
        if (!version) version=await readManifest('/proxy/'+encodeURIComponent(path),signal);
        signal?.throwIfAborted();
        return version;
    }
    async function request(path,init) {
        const response=await fetchImpl('/api/extensions/'+path,init);
        if (!response.ok) {
            const message=(await response.text()).trim();
            throw Error('TT '+response.status+'：'+(message.slice(0,500)||response.statusText||'扩展接口请求失败'));
        }
        try {return await response.json();}
        catch {throw Error('TT 扩展接口返回的不是有效 JSON，请确认酒馆版本。');}
    }

    async function target(signal) {
        const name=ownExtensionName(modulePath);
        const entries=await request('discover',{method:'GET',cache:'no-store',signal});
        const entry=Array.isArray(entries)?entries.find(row=>row?.name===name):null;
        const type=String(entry?.type??entry?.extension_type??'').toLowerCase();
        if (!entry || !['global','local'].includes(type))
            throw Error('TT 未识别本插件的安装来源，无法安全更新。请从扩展管理器通过仓库地址安装。');
        // Same external ID convention as TT's own extension manager.
        return {extensionName:name.slice('third-party'.length),global:type==='global'};
    }

    async function call(action,signal) {
        const body=await target(signal);
        signal?.throwIfAborted();
        return request(action,{method:'POST',headers:getHeaders(),body:JSON.stringify(body),signal});
    }

    return {
        version:VERSION,
        async check(signal) {
            const data=await call('version',signal);
            const currentCommitHash=String(data?.currentCommitHash??data?.current_commit_hash??'');
            const currentBranchName=String(data?.currentBranchName??data?.current_branch_name??'');
            const remoteUrl=String(data?.remoteUrl??data?.remote_url??'');
            const isUpToDate=data?.isUpToDate??data?.is_up_to_date;
            if (!remoteUrl || !currentCommitHash)
                throw Error('本插件缺少 Git 更新关联。手动复制或 ZIP 安装的版本请先通过 TT 仓库地址安装。');
            if (typeof isUpToDate!=='boolean') throw Error('TT 返回了未知的扩展版本格式。');
            const [installed,remote]=await Promise.all([
                installedVersion(signal),
                isUpToDate?Promise.resolve(''):remoteVersion(remoteUrl,currentBranchName,signal),
            ]);
            signal?.throwIfAborted();
            return {currentCommitHash,currentBranchName,remoteUrl,isUpToDate,installedVersion:installed,remoteVersion:remote};
        },
        async pull() {
            // No preliminary version check: TT fetches the configured branch itself.
            // Once started, avoid cancellation that could hide a completed disk update.
            const data=await call('update');
            const isUpToDate=data?.isUpToDate??data?.is_up_to_date;
            const shortCommitHash=String(data?.shortCommitHash??data?.short_commit_hash??'');
            if (typeof isUpToDate!=='boolean') throw Error('TT 更新结果无法确认，请在扩展管理器核对后刷新。');
            return {isUpToDate,shortCommitHash,installedVersion:await installedVersion()};
        },
    };
}

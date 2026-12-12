// Reuse the native TT extension manager; no custom Git downloader or file writes.
export const VERSION='1.4.0';

export function ownExtensionName(modulePath) {
    const match=/^\/scripts\/extensions\/third-party\/([^/]+)\/index\.js$/.exec(modulePath);
    if (!match) throw Error('无法识别本插件的安装目录，请从 TT 扩展管理器检查更新。');
    const folder=decodeURIComponent(match[1]);
    if (!folder || folder==='.' || folder==='..' || /[/\\\x00-\x1f]/.test(folder))
        throw Error('插件安装目录无效。');
    return 'third-party/'+folder;
}

export function createUpdater({modulePath,getHeaders,fetchImpl=(...args)=>globalThis.fetch(...args)}) {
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
            return {currentCommitHash,currentBranchName,remoteUrl,isUpToDate};
        },
        async pull() {
            // No preliminary version check: TT fetches the configured branch itself.
            // Once started, avoid cancellation that could hide a completed disk update.
            const data=await call('update');
            const isUpToDate=data?.isUpToDate??data?.is_up_to_date;
            const shortCommitHash=String(data?.shortCommitHash??data?.short_commit_hash??'');
            if (typeof isUpToDate!=='boolean') throw Error('TT 更新结果无法确认，请在扩展管理器核对后刷新。');
            return {isUpToDate,shortCommitHash};
        },
    };
}

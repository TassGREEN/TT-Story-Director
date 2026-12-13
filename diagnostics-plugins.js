import { ID, LEGACY_ID } from './catalog.js';

// The host may include private request data in an exception. Only errors we
// construct ourselves should reach the panel, Agent history or local bridge.
export class DiagnosticError extends Error {}

const ownFolder = decodeURIComponent(new URL('.',import.meta.url).pathname.split('/').at(-2));
export const ownId='third-party/'+ownFolder;
export const isWorkbench=manifest=>manifest?.display_name==='砚台 · TT 工作台' &&
    [manifest.css].flat().includes('director/style.css');

// Git upgrades retain the old install folder. If a new installation is also
// enabled, the canonical copy must own both the UI and the MCP rendezvous.
export function deferToPrimary(extensions,self=ownId) {
    if(self.toLowerCase()!==LEGACY_ID.toLowerCase()) return false;
    const primary=extensions.findExtension?.(ID);
    return Boolean(primary?.enabled && primary.name===ID && isWorkbench(extensions.getExtensionManifest?.(ID)));
}
const pluginKey = /^third-party\/[^/\s\\?#\x00-\x1f][^/\\?#\x00-\x1f]{0,107}$/u;
const validName = value => typeof value === 'string' && !/[\x00-\x1f\\:?&#<>]/.test(value) && value.trim().length > 0 && value.length <= 120;
const safeList = value => Array.isArray(value) ? value.filter(validName).slice(0,100) : [];
const byId = id => globalThis.document?.getElementById(id);
export const hasBai = () => globalThis.STBaiBaiBook?.apiVersion === 1 && typeof globalThis.STBaiBaiBook.getHistory === 'function';
export const HELPER='third-party/JS-Slash-Runner', TEMPLATE='third-party/ST-Prompt-Template';
// Probe readiness without invoking the APIs or a getter. Resolution is lazy:
// the extensions can load after us, get disabled, or be missing altogether.
export function formatSource(id) {
    try {
        const [name,method]=id===HELPER?['TavernHelper','getTavernRegexes']:['EjsTemplate','getFeatures'];
        const source=Object.getOwnPropertyDescriptor(globalThis,name)?.value;
        return source && typeof Object.getOwnPropertyDescriptor(source,method)?.value==='function'?source:null;
    } catch {return null;}
}
// The embedded engine deliberately shares this DOM ID but isn't evidence that
// the independently installed plugin was actually loaded by TT.
export const hasDirector = () => {
    const panel=byId('yd-story-director');
    return Boolean(panel && !panel.dataset?.twBundled);
};

export function pluginIds(extensions) {
    if (!Array.isArray(extensions?.extensionNames)) return [];
    return extensions.extensionNames.filter(name =>
        validName(name) && pluginKey.test(name) && !['third-party/.','third-party/..'].includes(name));
}

function entryState(id, manifest, enabled, issues) {
    // TT 2.4 asset-loader marks the element after the module import or CSS load.
    // This is distinct both from findExtension().enabled and from API readiness.
    const assets = ['js','css'].filter(key => manifest[key]);
    let ready = assets.length > 0;
    for (const key of assets) {
        const field = manifest[key];
        const path = Array.isArray(field) && field.length === 1 ? field[0] : field;
        const asset = byId((id+'-'+key).replace(/[^a-z0-9_-]/ig,'_'));
        const loaded = asset?.dataset?.tauritavernLoaded;
        if (typeof path !== 'string' || !path.trim()) {
            ready = false;
            issues.push(key.toUpperCase()+' 入口格式无效');
        } else if (loaded !== 'true') {
            ready = false;
            if (enabled) issues.push(key.toUpperCase()+(loaded === 'false'?' 加载失败':' 暂无加载完成标记'));
        }
    }
    return ready;
}

export function inspectPlugin(extensions,id) {
    if (!pluginIds(extensions).includes(id)) throw new DiagnosticError('未找到匹配的第三方插件，请刷新清单。');
    const found = extensions.findExtension(id);
    if (found?.name !== id || typeof found.enabled !== 'boolean') throw new DiagnosticError('插件 ID 无法唯一确认。');
    const raw = extensions.getExtensionManifest(id);
    const manifest = raw || {};
    const {enabled} = found;
    const scope = ['global','local'].includes(extensions.extensionTypes?.[id]) ? extensions.extensionTypes[id] : 'unknown';
    const name = validName(manifest.display_name) ? manifest.display_name : id.slice(12);
    const version = validName(manifest.version) ? manifest.version : '';
    const dependencies = safeList(manifest.dependencies);
    const requires = safeList(manifest.requires);
    const issues = [];
    if (!raw) issues.push('清单不可用');
    for (const item of dependencies) {
        if (!extensions.extensionNames.includes(item)) issues.push('缺少依赖：'+item);
        else if (!extensions.findExtension(item)?.enabled) issues.push('依赖未启用：'+item);
    }
    if (Array.isArray(extensions.modules)) {
        for (const mod of requires) if (!extensions.modules.includes(mod)) issues.push('缺少 Extras 模块：'+mod);
    }
    const own = [ID,ownId].some(key => key.toLowerCase() === id.toLowerCase());
    const entry = entryState(id,manifest,enabled,issues);
    const duplicate=!own && id===LEGACY_ID && isWorkbench(manifest);
    if(duplicate && enabled) issues.push('两份砚台均已启用，当前由 TT-Workbench 提供工作台。');
    const marker = own ? globalThis.__ttWorkbenchInstalled === true
        : id === 'third-party/ST-BaiBai-Book' ? hasBai()
        : id===HELPER || id===TEMPLATE ? Boolean(formatSource(id))
        : id === LEGACY_ID && !duplicate ? hasDirector() : null;
    if (enabled && entry && marker === false) issues.push('入口已加载，但未检测到运行标记');
    const canToggle = Boolean(!own && raw && scope !== 'unknown' &&
        typeof extensions.enableExtension === 'function' && typeof extensions.disableExtension === 'function');
    return {id,name,version,enabled,entry,issues,canToggle,dependencies,requires,scope,marker};
}

export function listPlugins(extensions) {
    if (!Array.isArray(extensions?.extensionNames) || !extensions.findExtension || !extensions.getExtensionManifest)
        throw new DiagnosticError('当前环境无法读取 TT 扩展清单。');
    const plugins = pluginIds(extensions).map(id=>{
        try {
            const {name,version,enabled,entry,issues,canToggle} = inspectPlugin(extensions,id);
            return {id,name,version,enabled,entry,issues,canToggle};
        } catch {
            return {id,name:id.slice(12),version:'',enabled:false,entry:false,issues:['清单或状态读取失败'],canToggle:false};
        }
    });
    return {total:plugins.length,enabled:plugins.filter(p=>p.enabled).length,plugins};
}

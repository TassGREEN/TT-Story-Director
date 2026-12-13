import { inspectPlugin, pluginIds } from '../diagnostics-plugins.js';
import { BridgeFault } from './contract.js';

// Deliberately map the installed extensions' actual settings roots. Never
// enumerate extension_settings or treat an MCP argument as a property path.
const bool={type:'boolean'};
const range=(min,max)=>({type:'integer',min,max});
const oneOf=(...values)=>({type:'enum',values});
const supported=new Map([
    ['third-party/ST-SevenDaysCal',['schedule-planner',{
        fabShow:bool,themeMode:oneOf('auto','day','night'),notifyMode:oneOf('off','lite','full'),
        inlineRenderEnabled:bool,inlineRenderDepth:range(0,100),injectEnabled:bool,linesInject:bool,
        storyClockEnabled:bool,memoryEnabled:bool,
    }]],
    ['third-party/ST-BaiBai-Book',['baibai_book',{
        autoSummaryEnabled:bool,summaryOnlyMode:bool,keepRecent:range(1,100),
        summaryMaxRetries:range(0,5),'ui.showTopBar':bool,'ui.showFloorPanel':bool,
    }]],
    ['third-party/JS-Slash-Runner',['tavern_helper',{
        'render.depth':range(0,100),'render.depth_ignore_hidden':bool,'render.allow_streaming':bool,
    }]],
    ['third-party/LittleWhiteBox',['LittleWhiteBox',{maxRenderedMessages:range(0,9999),renderEnabled:bool}]],
    ['third-party/ST-Prompt-Template',['EjsTemplate',{
        debug_enabled:bool,depth_limit:range(-1,100),cache_size:range(1,1024),
    }]],
    ['third-party/ST-Vertex-PayGo',['vertex-paygo-costs',{
        messageCostPlacement:oneOf('avatar','footer','header','hidden'),messageCostRecentCount:range(1,1000),
    }]],
]);

const accepts=(rule,v)=>rule.type==='boolean'?typeof v==='boolean':rule.type==='enum'?rule.values.includes(v):
    Number.isSafeInteger(v) && v>=rule.min && v<=rule.max;
const own=(o,k)=>o && typeof o==='object'?Object.getOwnPropertyDescriptor(o,k)?.value:undefined;
function locate(extensions,id,field) {
    const config=supported.get(id);
    if(!config || !Object.hasOwn(config[1],field)) return;
    const [root,fields]=config;
    const rule=fields[field];
    const path=field.split('.');
    const key=path.pop();
    const parent=path.reduce(own,own(extensions.extension_settings,root));
    const value=own(parent,key);
    if(!accepts(rule,value) || !Object.getOwnPropertyDescriptor(parent,key).writable) return;
    return {parent,key,rule,value};
}

export function readSettings(extensions,{id}) {
    const plugins=[];
    for(const key of pluginIds(extensions)) {
        if(!supported.has(key) || (id!==undefined && key!==id)) continue;
        const fields=[];
        for(const field of Object.keys(supported.get(key)[1])) {
            const item=locate(extensions,key,field);
            if(item) fields.push({field,...item.rule,value:item.value});
        }
        plugins.push({id:key,fields});
    }
    return {plugins,note:'仅列出已初始化、类型匹配的允许字段。修改后可能需要重新打开 TT。'};
}

export async function changeSetting({extensions,host,review,markReload},{id,field,value}) {
    const before=locate(extensions,id,field);
    if(!before || typeof host?.saveSettings!=='function') throw new BridgeFault('unavailable');
    const plugin=inspectPlugin(extensions,id);
    if(!plugin.canToggle) throw new BridgeFault('unavailable');
    if(!accepts(before.rule,value)) throw new BridgeFault('invalid');
    if(before.value===value) return {id,field,value,changed:false};
    return review({
        title:'修改「'+plugin.name+'」的配置？',confirmLabel:'保存这项修改',
        detail:id+'\n'+field+'：'+JSON.stringify(before.value)+' → '+JSON.stringify(value)+
            '\n将调用 TT 保存设置。可能影响其他聊天、后续日志或自动请求；部分插件需要重开 TT 才生效。',
    },async()=>{
        const current=locate(extensions,id,field);
        const now=inspectPlugin(extensions,id);
        if(current?.parent!==before.parent || current.value!==before.value || !now.canToggle ||
            now.name!==plugin.name || now.enabled!==plugin.enabled || now.version!==plugin.version || now.scope!==plugin.scope)
            throw new BridgeFault('stale');
        current.parent[current.key]=value;
        let saved=false;
        try {
            saved=await host.saveSettings()===true;
            if(!saved || locate(extensions,id,field)?.value!==value) throw new BridgeFault('unknown');
        } catch {
            // Restore only our own unconfirmed in-memory edit. Never overwrite
            // a concurrent edit, retry the save or claim an on-disk rollback.
            if(!saved && current.parent[current.key]===value) current.parent[current.key]=before.value;
            throw new BridgeFault('unknown');
        }
        markReload();
        return {id,field,previous:before.value,value,changed:true,reloadRequired:true};
    });
}

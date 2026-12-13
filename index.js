import { registerTools } from './catalog.js';
import { createDiagnostics } from './diagnostics.js';
import { deferToPrimary } from './diagnostics-plugins.js';
import { createBridge } from './bridge/client.js';
import { createPreferences } from './bridge/preferences.js';
import { createConnections } from './connections.js';
import { directorStatus } from './director-dock.js';
import { savingProfile } from './profile.js';

const fail=message=>globalThis.toastr?.error?.(message,'砚台');
function installEntries(show) {
    const menu=document.createElement('div');
    menu.id='tt-workbench-launch';
    menu.className='list-group-item flex-container flexGap5 interactable';
    menu.tabIndex=0;
    menu.setAttribute('role','button');
    menu.innerHTML='<i class="fa-solid fa-feather-pointed" aria-hidden="true"></i><span>砚台 · TT 工作台</span>';
    menu.onclick=show;
    menu.onkeydown=e=>{if (['Enter',' '].includes(e.key)){e.preventDefault();show();}};
    const settings=document.createElement('button');
    settings.className='menu_button menu_button_icon';
    settings.type='button';
    settings.id='tt-workbench-settings';
    settings.textContent='砚台 · 打开工作台';
    settings.onclick=show;
    function attach() {
        const a=document.getElementById('extensionsMenu');
        const b=document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (a && !menu.isConnected) a.prepend(menu);
        if (b && !settings.isConnected) b.prepend(settings);
        return a && b;
    }
    if (!attach()) {
        const observer=new MutationObserver(()=>{ if (attach()) observer.disconnect(); });
        observer.observe(document.body,{childList:true,subtree:true});
        setTimeout(()=>observer.disconnect(),30000);
    }
}

async function launch() {
    const host=window.__TAURITAVERN__;
    await (host?.ready ?? window.__TAURITAVERN_MAIN_READY__);
    const [extensions,tt]=await Promise.all([import('/scripts/extensions.js'),import('/script.js')]);
    if(window.__ttWorkbenchInstalled || deferToPrimary(extensions)) return;
    window.__ttWorkbenchInstalled=true;
    try {start(extensions,tt);}
    catch(e) {window.__ttWorkbenchInstalled=false;throw e;}
}

function start(extensions,tt) {
    const api=window.__TAURITAVERN__?.api ?? {};
    const context=()=>window.SillyTavern.getContext();
    const busy=()=>Boolean(tt.isGenerating?.() || tt.is_send_press || document.body.dataset.generating==='true');
    let panel,opening,bridgeState={status:'off',message:''};
    const preferences=createPreferences();
    const working=()=>busy() || tt.isChatSaving || tt.canSubmitAgentGuidance?.('x') ||
        directorStatus().busy || diagnostics.isWorking();
    const connections=createConnections({api,context,busy:working});
    // Aggregate only. This is a best-effort preflight, not an exit command.
    async function restartReady() {
        const {activeRuns}=await api.agent.sessions.list();
        const composer=document.getElementById('send_textarea');
        if(!Array.isArray(activeRuns) || !composer) return null;
        return !(working() || activeRuns.length || savingProfile(api) || panel?.pending ||
            composer.value.length || document.querySelector('.ttia-composer textarea')?.value.length ||
            document.getElementById('file_form_input')?.files?.length ||
            document.querySelector('dialog[open], #curEditTextarea, .reasoning_edit_textarea, .mes_edit_textarea'));
    }
    const services={
        api,context,busy,tt,connections,
        get bridgeState(){return bridgeState;},
        get bridgeEnabled(){return bridge.enabled;},
        get bridgeMode(){return bridge.mode;},
        get rememberedMode(){return bridge.rememberedMode;},
        get receiving(){return bridge.receiving;},
        setBridgeMode(next) {
            bridge.setMode(next);
            diagnostics.record('bridge_'+next,'ui');
        },
        setBridge,
        get tools(){return registered;},
        copy:async text=>{
            const {writeClipboardText}=await import('/tauri-bridge.js');
            await writeClipboardText(text);
        },
    };
    const diagnostics=createDiagnostics({api,extensions,context,busy,connections,restartReady,host:tt,getMode:()=>bridge.mode,
        getRememberedMode:preferences.mode,getTools:()=>registered,
        approve:async item=>(await getPanel()).approve(item),
        onEvent:event=>panel?.onEvent(event),
    });
    services.diagnostics=diagnostics;
    const bridge=createBridge({
        preferences,
        execute:(name,args,meta)=>diagnostics.execute(name,args,meta),
        onState:state=>{bridgeState=state;panel?.onBridge();},
    });
    function syncBridge() {
        const enabled=preferences.enabled();
        if(enabled!==bridge.enabled) {
            if(enabled) bridge.start();
            else bridge.stop();
            diagnostics.record(enabled?'bridge_connected':'bridge_disconnected');
        } else if(enabled) bridge.syncMode();
        panel?.onBridge();
    }
    function setBridge(value) {
        if(value===bridge.enabled) return;
        try {preferences.setEnabled(value);}
        catch(error) {
            if(!value) bridge.stop();
            throw error;
        }
        syncBridge();
    }
    // The transport and diagnostic tools do not depend on the UI bundle or a working model.
    syncBridge();
    const onStorage=event=>{
        try {if(preferences.relevant(event)) syncBridge();}
        catch {fail('无法同步本机调试桥状态。');}
    };
    window.addEventListener('storage',onStorage);
    const registered=registerTools(api,services.diagnostics.execute);
    function getPanel() {
        if (!opening) opening=import('./ui.js').then(async m=>panel=await m.mount(services))
            .catch(e=>{opening=null;throw e;});
        return opening;
    }
    function show() {
        getPanel().then(p=>p.open()).catch(e=>{
            console.error('[TT-Workbench] panel',e?.name);
            fail('未能加载工作台界面。请检查版本文件是否完整。');
        });
    }
    installEntries(show);
    diagnostics.record('workbench_ready');
    window.addEventListener('pagehide',()=>{
        window.removeEventListener('storage',onStorage);
        panel?.dispose();bridge.stop();diagnostics.dispose();
    },{once:true});
}

if (window.top===window && !window.__ttWorkbenchInstalled) {
    void launch().catch(e=>{
        console.error('[TT-Workbench] startup',e?.name);
        fail('启动失败，请确认当前版本支持 TT 公开接口。');
    });
}

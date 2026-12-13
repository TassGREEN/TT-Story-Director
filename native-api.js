// TT's drawer owns the connection manager, credentials, provider-specific
// subtree gates and their listeners. Project the *same* light-DOM subtree
// through a slot; never clone a field or read / serialize its value.
const slotName='tt-native-connections';
const nativePanel=()=>globalThis.document?.getElementById?.('rm_api_block');
export function nativeSettingsAvailable() {
    const panel=nativePanel();
    return Boolean(panel?.querySelector('#main_api') && (panel.parentElement?.id==='sys-settings-button' ||
        (panel.parentElement?.id==='tt-workbench' && panel.slot===slotName)));
}

export function apiDock(slot,notice,hide) {
    slot.name=slotName;
    let restore;
    function release() {
        const action=restore;
        restore=null;
        action?.();
    }
    function mount() {
        if(restore || !slot.isConnected) return;
        const panel=nativePanel(),host=slot.getRootNode().host;
        if(!nativeSettingsAvailable() || host?.id!=='tt-workbench' || panel.parentElement?.id!=='sys-settings-button') {
            notice.hidden=false;
            return;
        }
        notice.hidden=true;
        const parent=panel.parentNode;
        const after=panel.nextSibling;
        const marker=document.createComment('砚台 · 酒馆 API 原位');
        const original=['slot','data-tt-sensitive'].map(key=>[key,panel.getAttribute(key)]);
        const onNative=event=>{
            // A click on TT's own plug takes precedence over the dock.
            if(event.target?.closest?.('#sys-settings-button > .drawer-toggle, .drawer-opener[data-target="sys-settings-button"]')) {
                release();
                hide();
            }
        };
        parent.insertBefore(marker,panel);
        restore=()=>{
            document.removeEventListener('click',onNative,true);
            if(marker.parentNode) marker.replaceWith(panel);
            else if(panel.parentNode===host) parent.insertBefore(panel,after?.parentNode===parent?after:null);
            for(const [key,value] of original) {
                if(value===null) panel.removeAttribute(key);
                else panel.setAttribute(key,value);
            }
        };
        try {
            panel.dataset.ttSensitive='true';
            panel.slot=slotName;
            host.append(panel);
            document.addEventListener('click',onNative,true);
        } catch {
            release();
            notice.hidden=false;
        }
    }
    return {mount,release};
}

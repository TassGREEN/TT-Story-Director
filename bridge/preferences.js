import { MODES } from './contract.js';

// Separate from the MCP transport and its per-request rendezvous. Turning the
// bridge off must not lose the last choice or turn it back on at next launch.
const switchKey='ttWorkbench:bridge:v1';
const modeKey='ttWorkbench:bridge:mode:v1';

export class PreferenceError extends Error {
    constructor(message) {super(message);this.name='PreferenceError';}
}

// Only the saved local selection is authoritative. Release archives and MCP
// requests never supply permissions, even during an in-place installation.
export function createPreferences({storage=()=>globalThis.localStorage}={}) {
    const read=key=>{try{return storage().getItem(key);} catch {return undefined;}};
    const enabled=()=>read(switchKey)==='on';
    const mode=()=>{
        const choice=read(modeKey);
        return MODES.includes(choice)?choice:'read';
    };
    function remember(choice) {
        if(!MODES.includes(choice)) throw TypeError('无效的调试桥档位。');
        try {
            storage().setItem(modeKey,choice);
            if(read(modeKey)===choice) return;
        } catch {}
        // If the previous choice was more permissive, never leave it in place
        // just because storage is full. Removing it restores the read default.
        try {storage().removeItem(modeKey);} catch {}
        if(read(modeKey)!==null) {
            try {storage().removeItem(switchKey);} catch {}
            throw new PreferenceError('本机存储不可用，本窗口已停止接收请求。请检查存储和桥开关。');
        }
        throw new PreferenceError('未能保存权限，已回到只读。请检查本机存储空间。');
    }
    function setEnabled(value) {
        if(value && !MODES.includes(read(modeKey))) remember('read');
        try {
            if(value) storage().setItem(switchKey,'on');
            else storage().removeItem(switchKey);
            if(read(switchKey)===(value?'on':null)) return;
        } catch {}
        throw new PreferenceError('未能保存调试桥开关。请检查本机存储，重启后再核对。');
    }
    const relevant=event=>event.storageArea===storage() &&
        (event.key===switchKey || event.key===modeKey || event.key===null);
    return {enabled,mode,setEnabled,remember,relevant};
}

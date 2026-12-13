import {boot} from './app.js';

// Keep TT's own composer and generation route. Unlike the standalone entry,
// the bundled engine owns no menu, extension updater, or second background task.
export function createBuiltin({context,tt,busy,bridgeBusy,reopen,connections,corrections,manage},worldInfo) {
    const {eventSource:events,eventTypes:types}=context();
    if(!events?.on || !(events.removeListener || events.off) || !types?.CHAT_CHANGED)
        throw Error('当前酒馆缺少故事导演所需的聊天事件，请重开 TT 后再试。');
    const listeners=[];
    const input=()=>document.getElementById('send_textarea');
    const host={
        context,input,events,types,reopen,connections,corrections,manage,
        listen(type,handler) {
            events.on(type,handler);
            listeners.push([type,handler]);
        },
        worldbooks:{names:()=>worldInfo.selected_world_info,load:name=>worldInfo.loadWorldInfo(name)},
        baibai:()=>globalThis.STBaiBaiBook,
        busy:()=>Boolean(busy() || bridgeBusy() || corrections?.busy || tt.canSubmitAgentGuidance?.('x')),
        attached:()=>Boolean(document.getElementById('file_form_input')?.files?.length),
        blocked:()=>Boolean(input()?.disabled || input()?.readOnly ||
            document.querySelector('dialog[open], #curEditTextarea, .reasoning_edit_textarea, .mes_edit_textarea, #send_but[disabled]') ||
            document.getElementById('tt-workbench')?.shadowRoot?.querySelector('dialog[open]') ||
            !types.MESSAGE_RECEIVED || !types.GENERATION_STOPPED ||
            !tt.sendTextareaMessage || !tt.waitForGenerationIdle),
        notifyInput:node=>node.dispatchEvent(new Event('input',{bubbles:true})),
        send:()=>tt.sendTextareaMessage(),
        idle:()=>tt.waitForGenerationIdle(),
    };
    let panel;
    function dispose() {
        panel?.stop();
        panel?.dispose?.();
        for(const [type,fn] of listeners) (events.removeListener || events.off).call(events,type,fn);
        listeners.length=0;
        panel?.root.remove();
        panel?.mini.remove();
    }
    try {
        panel=boot(host);
        document.body.append(panel.root,panel.mini);
        return {...panel,dispose};
    } catch(error) {
        dispose();
        throw error;
    }
}

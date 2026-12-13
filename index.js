import * as tt from '/script.js';
import * as openai from '/scripts/openai.js';
import * as worldInfo from '/scripts/world-info.js';
import { boot } from './app.js';
import { createUpdater } from './updater.js';

if (window.top === window && !document.getElementById('yd-story-director')) {
    const context = () => globalThis.SillyTavern.getContext();
    const input = () => document.getElementById('send_textarea');
    const host = {
        context, input, events:context().eventSource, types:context().eventTypes,
        worldbooks:{names:()=>worldInfo.selected_world_info,load:name=>worldInfo.loadWorldInfo(name)},
        baibai:()=>globalThis.STBaiBaiBook,
        busy: () => Boolean(tt.isGenerating?.() || tt.is_send_press || tt.canSubmitAgentGuidance?.('x') ||
            document.body.dataset.generating === 'true'),
        attached: () => Boolean(document.getElementById('file_form_input')?.files?.length),
        blocked: () => Boolean(input()?.disabled || input()?.readOnly ||
            document.querySelector('dialog[open], .mes_edit_textarea, #send_but[disabled]') ||
            !tt.sendTextareaMessage || !tt.waitForGenerationIdle),
        notifyInput: el => el.dispatchEvent(new Event('input',{bubbles:true})),
        send: () => tt.sendTextareaMessage(),
        idle: () => tt.waitForGenerationIdle(),
    };
    const updater=createUpdater({modulePath:new URL(import.meta.url).pathname,getHeaders:()=>tt.getRequestHeaders()});
    boot(host,openai.createGenerationParameters,updater);
}

// Optional integration test for the companion TT Web Host browser fixture.
// All settings, cards, prompts and writes stay in the synthetic backend.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const source=process.env.TT_SOURCE;
if(!source) throw Error('Set TT_SOURCE to a built TauriTavern source checkout (not an installation or data folder).');
const {createBrowserRuntime,captureBrowserErrors}=await import(pathToFileURL(resolve(source,'tests/browser/runtime.mjs')));
const {HOSTS}=await import(pathToFileURL(resolve(source,'tests/helpers/host-identity.mjs')));
const json=(obj)=>JSON.parse(JSON.stringify(obj));

for (const identity of [HOSTS.windows,HOSTS.android]) test('TT Web Host '+identity.platform,async()=>{
    const {window:w,load,fixture,startHost,getModule}=await createBrowserRuntime({identity});
    const {errors,failed}=captureBrowserErrors(w);
    const direct=fixture.backend.handle.bind(fixture.backend);
    const read=()=>JSON.parse(JSON.parse(direct({method:'POST',url:'/api/settings/get',body:'{}',headers:{}}).body).settings);
    const generated=[];
    fixture.backend.handle=request=>{
        const res=direct(request);
        if(request.url.endsWith('/generate')) generated.push(request.url);
        if(request.url==='/api/settings/get'){
            const payload=JSON.parse(res.body);
            const cfg=JSON.parse(payload.settings);
            cfg.main_api='openai';
            cfg.oai_settings.preset_settings_openai??='Default';
            payload.settings=JSON.stringify(cfg);
            payload.world_names.push('Harbor, Sunset');
            payload.themes.push({...payload.themes[0],name:'Twilight'});
            payload.openai_setting_names=[cfg.oai_settings.preset_settings_openai,'Demo'];
            payload.openai_settings=[JSON.stringify({temperature:1}),JSON.stringify({temperature:0.33})];
            res.body=JSON.stringify(payload);
        }
        if(request.url==='/api/characters/all') {
            const cards=JSON.parse(res.body);
            const other={...cards[0],avatar:'Other.png',name:'Other',fav:true};
            other.data={...other.data,name:'Other',extensions:{...other.data.extensions,fav:true}};
            other.json_data=JSON.stringify({...JSON.parse(other.json_data),name:'Other',fav:true,data:other.data});
            res.body=JSON.stringify([...cards,other]);
        }
        if(request.url==='/api/characters/get' && JSON.stringify(request.body).includes('Other.png')) {
            const other=JSON.parse(res.body);
            Object.assign(other,{avatar:'Other.png',name:'Other',fav:true});
            other.data.name='Other';
            other.data.extensions.fav=true;
            other.json_data=JSON.stringify({...JSON.parse(other.json_data),name:'Other',fav:true,data:other.data});
            res.body=JSON.stringify(other);
        }
        return res;
    };
    let app;
    try {
        await startHost();
        const tt=(await load('script.js')).namespace;
        const {eventSource,event_types}=getModule('scripts/events.js').namespace;
        const listening=[event_types.APP_READY,event_types.EXTENSION_SETTINGS_LOADED,event_types.SETTINGS_UPDATED,
            event_types.WORLDINFO_ENTRIES_LOADED].map(e=>new Promise(res=>eventSource.once(e,res)));
        w.jQuery.holdReady(false);
        await Promise.race([Promise.all(listening),failed]);
        const ctx=()=>w.SillyTavern.getContext();
        const log=[],callbacks=new Map();
        const path=file=>fileURLToPath(new URL('../'+file,import.meta.url));
        const {createDiagnostics}=(await load(path('diagnostics.js'))).namespace;
        const {registerTools}=(await load(path('catalog.js'))).namespace;
        // happy-dom 20.11.x doesn't refresh selectedIndex for a multi-select on option.selected.
        // Mirror HTMLSelectElement's first selected option. Do not touch actual option states.
        const selector=w.document.getElementById('world_info');
        const index=Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype,'selectedIndex');
        Object.defineProperty(selector,'selectedIndex',{configurable:true,get(){
            return Array.from(this.options).findIndex(o=>o.selected);
        },set(i){index.set.call(this,i);}});
        const api=w.__TAURITAVERN__.api;
        app=createDiagnostics({api,context:ctx,host:tt,getTools:()=>registration,
            extensions:getModule('scripts/extensions.js').namespace,busy:()=>tt.isGenerating(),
            approve:prompt=>{log.push(prompt);return true;}});
        // Web Host accepts tool registration but has no model runner. Invoke the
        // exact Session callbacks below, without contacting a provider.
        const registration=await registerTools({agent:{tools:{register:async(def,call)=>{
            await api.agent.tools.register(def,call);
            callbacks.set(def.name,call);
        }}}},app.execute);
        const run=async(name,args={})=>{
            const before=log.length;
            const result=await Promise.race([callbacks.get(name)(Object.assign(Object.create(null),args),
                {signal:new w.AbortController().signal,target:{kind:'session'},runId:'offline'}),failed]);
            assert.equal(log.length,before+(name==='tt_workspace'?0:1),name+' review count');
            if(log.length>before && !log.at(-1).write)
                assert.deepEqual(JSON.parse(log.at(-1).preview),json(result));
            return json(result);
        };
        const info=await run('tt_workspace');
        assert.deepEqual(info.session,{registered:17,failed:[]});
        assert.deepEqual(info.capabilities,{openCharacter:true,selectPreset:true,setWorldbook:true,setTheme:true});
        assert.equal(info.counts.characters,2);
        assert.equal(info.counts.themes,2);
        assert.equal(info.counts.presets,2);
        assert.equal(info.counts.worldbooks,2);
        const cards=await run('tt_characters');
        assert.equal((await run('tt_characters',{filter:'favorites'})).items[0].avatar,'Other.png');
        const presets=await run('tt_presets');
        const themes=await run('tt_themes');
        const books=await run('tt_worldbooks');
        assert.deepEqual(books.items[0].sources,['character']);
        const theme=await run('tt_set_display',{theme:'Twilight'});
        assert.equal(theme.effective,true);
        assert.equal(read().power_user.theme_fallback,'Twilight');
        const style=(await run('tt_workspace')).display;
        const active={layout:'document',fontPercent:113,reducedMotion:!style.reducedMotion,noBlur:!style.noBlur,noShadows:!style.noShadows};
        if(info.adjustable.includes('widthPercent')) active.widthPercent=74;
        const applied=await run('tt_set_display',active);
        assert.equal(applied.changed,true);
        const user=read().power_user;
        assert.equal(user.font_scale,1.13);
        assert.equal(user.chat_display,2);
        assert.equal(user.reduced_motion,active.reducedMotion);
        assert.equal(user.fast_ui_mode,active.noBlur);
        assert.equal(user.noShadows,active.noShadows);
        if(active.widthPercent) assert.equal(user.chat_width,74);
        assert(w.document.body.classList.contains('documentstyle'));
        assert.equal(w.document.documentElement.style.getPropertyValue('--fontScale'),'1.13');
        await run('tt_set_display',applied.previous);
        assert.deepEqual((await run('tt_workspace')).display,style);
        await run('tt_set_display',{theme:themes.items[0].name});
        assert.equal(read().power_user.theme_fallback,themes.items[0].name);
        const name='Harbor, Sunset';
        await run('tt_set_worldbook',{name,enabled:true});
        assert(read().world_info_settings.world_info.globalSelect.includes(name));
        await run('tt_set_worldbook',{name:books.items[0].name,enabled:true});
        assert.deepEqual(read().world_info_settings.world_info.globalSelect,[books.items[0].name,name]);
        await run('tt_set_worldbook',{name:books.items[0].name,enabled:false});
        assert.deepEqual(read().world_info_settings.world_info.globalSelect,[name]);
        await run('tt_set_worldbook',{name,enabled:false});
        assert.deepEqual(read().world_info_settings.world_info.globalSelect,[]);
        await run('tt_select_preset',{name:'Demo'});
        assert.equal(read().oai_settings.preset_settings_openai,'Demo');
        assert.equal(read().oai_settings.temp_openai,0.33);
        await run('tt_select_preset',{name:presets.items[0].name});
        assert.equal(read().oai_settings.temp_openai,1);
        const second=cards.items.find(c=>!c.current);
        const opened=await run('tt_open_character',{avatar:second.avatar});
        assert.equal(opened.changed,true);
        assert.equal(ctx().characters[ctx().characterId].avatar,second.avatar);
        assert.deepEqual(generated,[]);
        assert.deepEqual(errors,[]);
    } finally {
        app?.dispose();
        await w.happyDOM.close();
    }
});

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

// Keep TT's actual compatibility routes, scope mapping and lifecycle flush.
// Only the two native Git commands and final page navigation are simulated.
async function checkUpdates({w,load,path,tt,identity}) {
    const {createUpdater}=(await load(path('updater.js'))).namespace;
    const {VERSION,ID,LEGACY_ID}=(await load(path('catalog.js'))).namespace;
    const global=identity===HOSTS.android;
    const id=global?LEGACY_ID:ID;
    const extensions={extensionTypes:{[id]:global?'global':'local'},
        findExtension:key=>key===id?{name:key,enabled:true}:null,
        getExtensionManifest:()=>({version:VERSION,display_name:'砚台 · TT 工作台',css:'director/style.css'})};
    const core=w.__TAURI__.core,original=core.invoke,seen=[];
    const {registerLifecycleFlushHandler}=(await load('tauri/main/services/lifecycle/lifecycle-flush-service.js')).namespace;
    const off=registerLifecycleFlushHandler('test-update',()=>seen.push('flush'));
    core.invoke=async(command,args,options)=>{
        if(command==='get_extension_version' || command==='update_extension') {
            seen.push([command,json(args)]);
            return command==='get_extension_version'?{
                current_branch_name:'main',current_commit_hash:'a'.repeat(40),is_up_to_date:false,
                remote_url:'https://github.com/TassGREEN/TT-Workbench.git',
            }:{short_commit_hash:'b123456',is_up_to_date:false};
        }
        return original(command,args,options);
    };
    try {
        const updates=createUpdater({tt,extensions,id,ready:async()=>true,reload:()=>seen.push('reload')});
        let info;
        updates.subscribe(state=>{info=state;});
        await updates.run(true,()=>true);
        const args={extensionName:id,global};
        assert.deepEqual(seen,[['get_extension_version',args],['update_extension',args],'flush','reload'],info.message);
        assert.equal(updates.installed,'b123456');
    } finally {off();core.invoke=original;}
}

// Exercise the actual native drawer, not a synthetic replacement. The Web
// Host routes all changes to its own throwaway backend on both platforms.
async function checkDrawer(w,load,path,ctx,getModule) {
    const {apiDock,nativeSettingsAvailable}=(await load(path('native-api.js'))).namespace;
    const doc=w.document;
    const el=id=>doc.getElementById(id);
    const panel=el('rm_api_block'),parent=panel.parentElement,next=panel.nextSibling;
    const source=el('chat_completion_source'),url=el('custom_api_url_text');
    const model=el('custom_model_id'),key=el('api_key_custom'),profiles=el('connection_profiles');
    assert(profiles && panel.contains(profiles) && el('create_connection_profile'));
    assert.equal(source.value,'custom');
    assert(url && model && key && panel.querySelector('.manage-api-keys[data-key="api_key_custom"]'));
    const {oai_settings}=getModule('scripts/openai.js').namespace;
    const host=doc.createElement('div');
    host.id='tt-workbench';
    doc.body.append(host);
    const root=host.attachShadow({mode:'open'}),slot=doc.createElement('slot');
    root.append(slot);
    const dock=apiDock(slot,doc.createElement('p'),()=>assert.fail('unexpected drawer toggle'));
    const {getTopLevelDrawerPanel}=(await load('scripts/drawers.js')).namespace;
    const toggle=parent.querySelector('.drawer-toggle');
    assert(getTopLevelDrawerPanel(toggle)===panel);
    const before={url:url.value,model:model.value};
    function input(field,value) {
        field.value=value;
        field.dispatchEvent(new w.Event('input',{bubbles:true,composed:true}));
    }
    try {
        dock.mount();
        assert(panel.parentNode===host && nativeSettingsAvailable());
        assert(el('connection_profiles')===profiles && el('main_api').value==='openai');
        assert.equal(doc.querySelectorAll('#rm_api_block').length,1);
        assert(getTopLevelDrawerPanel(toggle)===panel);
        input(url,'https://isolated.invalid/v1');
        input(model,'fixture-test-model');
        assert.equal(oai_settings.custom_url,'https://isolated.invalid/v1');
        assert.equal(oai_settings.custom_model,'fixture-test-model');
        input(url,before.url);
        input(model,before.model);
        // happy-dom 20.11.6 points optgroup.parentNode at the select's raw
        // target instead of its Proxy after *any* ancestor move. Reconnect
        // those same groups for jQuery :selected. No browser-side workaround.
        if(source.firstElementChild.parentNode!==source) source.append(...source.children);
        assert(source.contains(source.options[0]));
        w.jQuery(source).val('deepseek').trigger('change');
        assert.equal(oai_settings.chat_completion_source,'deepseek');
        assert(el('api_key_deepseek') && el('main_api') && el('connection_profiles')===profiles);
        w.jQuery(source).val('custom').trigger('change');
        assert.equal(oai_settings.chat_completion_source,'custom');
        assert(el('custom_api_url_text')===url && el('api_key_custom')===key && el('custom_model_id')===model);
        assert.equal(ctx().chatCompletionSettings.custom_model,before.model);
    } finally {dock.release();host.remove();}
    assert(panel.parentNode===parent && panel.nextSibling===next && !panel.hasAttribute('slot'));
    assert(getTopLevelDrawerPanel(toggle)===panel && el('connection_profiles')===profiles);
}

// Fake only the storage IPC. TT still encodes/decodes UTF-8, handles byte
// framing, and opens/closes streams through its production implementation.
async function checkMemory({load,w,path,api,sessions,shared,generated,profile}) {
    const {createSessionMemory}=(await load(path('memory/index.js'))).namespace;
    const {installExtensionStoreApi}=(await load('tauri/main/api/extension-store.js')).namespace;
    const {SUMMARY_TOOL,READ_TOOL,toolId}=(await load(path('catalog.js'))).namespace;
    const files=new Map(),reads=new Map(),writes=new Map();
    let serial=0;
    const invoke=async(command,args,options)=>{
        const id=++serial;
        switch(command) {
            case 'list_extension_store_keys':return [...files.keys()].filter(key=>key.endsWith('.md'));
            case 'begin_extension_store_commit':
                assert.equal(args.namespace,'tt-workbench');
                assert.equal(args.table,'assistant');
                writes.set(String(id),{key:args.key,parts:[]});
                return {sessionId:String(id),maxFrameBytes:64};
            case 'append_extension_store_commit_chunk': {
                const record=writes.get(options.headers['session-id']);
                const frame=options.headers['chunk-encoding']==='base64'?Buffer.from(args.data,'base64'):Buffer.from(args);
                record.parts.push(frame);
                return Number(options.headers.offset)+frame.length;
            }
            case 'finish_extension_store_commit': {
                const record=writes.get(args.sessionId);
                const bytes=Buffer.concat(record.parts);
                assert.equal(bytes.length,args.expectedSize);
                files.set(record.key,bytes);
                writes.delete(args.sessionId);
                return;
            }
            case 'open_extension_store_entry':
                if(!files.has(args.key)) return null;
                reads.set(id,[new w.Uint8Array(files.get(args.key)),new w.Uint8Array()]);
                return {readerId:id,mimeType:'text/plain'};
            case 'read_bytes':return reads.get(args.rid).shift();
            case 'plugin:resources|close':reads.delete(args.rid);return;
            default:assert.fail('unexpected extension IPC '+command);
        }
    };
    const old=api.extension?.store;
    installExtensionStoreApi({safeInvoke:invoke,invokeTransport:invoke});
    const memory=createSessionMemory({api:{extension:api.extension,agent:{sessions}},connections:shared});
    const granted=[toolId(SUMMARY_TOOL),toolId(READ_TOOL)];
    profile.tools.allow.push(...granted);
    try {
        await memory.automatic(true);
        await memory.saveNotes('','- 合成测试环境');
        assert.match(await memory.firstTurn(),/合成测试环境/);
        assert.equal(generated.length,1);
        assert(await memory.summarize('sample_session','sample_run'));
        assert.equal(generated.length,2);
        const payload=generated[1].payload;
        assert.equal(payload.type,'quiet');
        assert.equal(payload.model,'fixture-model');
        assert.equal(payload.secret_id,'fixture-ref');
        assert.match(payload.messages[1].content,/本次新问题/);
        assert.doesNotMatch(JSON.stringify(payload),/synthetic director|合成测试环境|Review lore/);
        assert.match(files.get('memory.md').toString(),/合成测试环境[\s\S]*A replayed reply/);
        assert.match(await memory.firstTurn(),/A replayed reply/);
        assert.equal(await memory.summarize('sample_session','sample_run'),false);
        assert.equal(generated.length,2);
        assert.equal(reads.size+writes.size,0);
    } finally {
        profile.tools.allow.splice(-2);
        api.extension.store=old;
        memory.dispose();
    }
}

// Use a real mounted chat and JSONL persistence. Neither a provider nor an
// installation is involved. One local repair and one replayed patch share a save.
async function checkCorrection({fixture,tt,w,ctx,callback,inspect,generated,service,runId,sessionId}) {
    const file='offline-correction';
    const content=['<story>参考正文绝不能发出。</story>','历史玩家','<story>桥上有雨。','另一条玩家','他推门而入。'];
    const msgs=content.map((mes,i)=>({name:i%2?'User':'Other',mes,is_user:!!(i%2),is_system:false,
        send_date:'2026-01-01T12:00:00Z',extra:{}}));
    Object.assign(msgs[2],{swipe_id:1,swipes:['原来的另一个版本',content[2]],
        swipe_info:[{extra:{}},{extra:{}}],variables:[{rank:1},{rank:2}]});
    const header={user_name:'User',character_name:'Other',chat_metadata:{integrity:'isolated-correction'}};
    fixture.chatFiles.set(file,[header,...msgs].map(row=>JSON.stringify(row)).join('\n'));
    await tt.openCharacterChat(file);
    assert.equal(ctx().chatId,file);
    assert.equal(ctx().chat.length,5);
    const before=generated.length;
    const meta={target:{kind:'session',sessionId},runId,signal:new w.AbortController().signal};
    const stored=fixture.chatFiles.get(file),mounted=json(ctx().chat);
    // Stub just the extensions' public read APIs, not TT's context, Session
    // or tool dispatcher. Nothing from the installed plugins is loaded here.
    const previousHelper=w.TavernHelper,previousEjs=w.EjsTemplate,calls=[];
    const priorSettings=ctx().extensionSettings.tavern_helper;
    let checked;
    try {
        ctx().extensionSettings.tavern_helper={render:{enabled:true,depth:2,depth_ignore_hidden:true}};
        w.TavernHelper={
            getTavernRegexes({type}) {calls.push(type);return [];},
            isCharacterTavernRegexesEnabled:()=>true,
            formatAsTavernRegexedString:()=>calls.push('forbidden'),
        };
        w.EjsTemplate={
            getFeatures() {calls.push('features');return {enabled:true,render_enabled:true,depth_limit:0};},
            allVariables:()=>calls.push('forbidden'),evalTemplate:()=>calls.push('forbidden'),
        };
        checked=await inspect(Object.assign(Object.create(null),{floors:'2-4'}),meta);
        assert.deepEqual(calls.sort(),['character','features','global']);
        assert.match(checked.results[0].helper,/超出范围/);
        assert.match(checked.results[0].template,/超出范围/);
        assert.match(checked.results[1].template,/在范围内/);
    } finally {
        if(previousHelper===undefined) delete w.TavernHelper; else w.TavernHelper=previousHelper;
        if(previousEjs===undefined) delete w.EjsTemplate; else w.EjsTemplate=previousEjs;
        if(priorSettings===undefined) delete ctx().extensionSettings.tavern_helper;
        else ctx().extensionSettings.tavern_helper=priorSettings;
    }
    assert.equal(checked.state,'checked');
    assert.deepEqual(json(checked.ids),[2,4]);
    assert.match(checked.results[0].body,/标签/);
    assert.doesNotMatch(JSON.stringify(checked),/桥上有雨|参考正文|他推门|rank|另一个版本/);
    assert.deepEqual(json(ctx().chat),mounted);
    assert.equal(fixture.chatFiles.get(file),stored);
    assert.equal(generated.length,before);
    const answer=await callback(Object.assign(Object.create(null),{floors:'2-4'}),meta);
    assert.equal(answer.state,'saved',answer.note);
    assert.deepEqual(json(answer.changed),[2,4]);
    assert.deepEqual(json(answer.skipped),[3]);
    assert.equal(generated.length,before+1);
    const sent=generated.at(-1).payload;
    assert.equal(sent.type,'quiet');
    assert.equal(sent.model,'fixture-model');
    assert.doesNotMatch(JSON.stringify(sent.messages),/参考正文|玩家|桥上有雨|另一个版本|rank|合成测试环境/);
    function records() {return fixture.chatFiles.get(file).split('\n').slice(1).map(line=>JSON.parse(line));}
    const saved=records();
    assert.deepEqual(saved.map(r=>r.mes),[...content.slice(0,2),content[2]+'</story>',content[3],'<story>'+content[4]+'</story>']);
    assert.deepEqual(saved[2].swipes,['原来的另一个版本',saved[2].mes]);
    assert.equal(saved[2].swipe_id,1);
    assert.deepEqual(saved[2].variables,msgs[2].variables);
    assert.deepEqual(json(ctx().chat.map(row=>row.mes)),saved.map(row=>row.mes));
    assert.equal((await service.run({action:'undo'})).state,'undone');
    assert.deepEqual(records().map(r=>r.mes),content);
    assert.deepEqual(records()[2].swipes,msgs[2].swipes);
    assert.equal(generated.length,before+1);
}

for (const identity of [HOSTS.windows,HOSTS.android]) test('TT Web Host '+identity.platform,async()=>{
    const {window:w,load,fixture,startHost,getModule}=await createBrowserRuntime({identity});
    const {errors,failed}=captureBrowserErrors(w);
    const direct=fixture.backend.handle.bind(fixture.backend);
    const read=()=>JSON.parse(JSON.parse(direct({method:'POST',url:'/api/settings/get',body:'{}',headers:{}}).body).settings);
    const generated=[];
    fixture.backend.handle=request=>{
        const res=direct(request);
        if(request.url.endsWith('/generate')) {
            generated.push({url:request.url,payload:JSON.parse(request.body)});
            if(generated.at(-1).payload.messages[0].content.includes('逐楼校对员')) {
                const replies=[{floor:4,edits:[{before:'他推门而入。',after:'<story>他推门而入。</story>'}]}];
                res.body=JSON.stringify({choices:[{message:{content:JSON.stringify({replies})}}]});
            }
        }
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
    let app,fixer;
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
        await checkUpdates({w,load,path,tt,identity});
        await checkDrawer(w,load,path,ctx,getModule);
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
            corrections:{invoke:(...args)=>fixer.invoke(...args),invokeCheck:(...args)=>fixer.invokeCheck(...args)},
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
        assert.deepEqual(info.session,{registered:21,failed:[]});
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

        // Use TT's Session save, Model Target conversion, LLM connection API,
        // ChatCompletionService and real Web Host request routing. Only IPC
        // persistence is in-memory; generation ends in the offline replay fixture.
        const {createConnections}=(await load(path('connections.js'))).namespace;
        const {installLlmConnectionsApi}=(await load('tauri/main/api/llm-connection.js')).namespace;
        const {createAgentSessionsApi}=(await load('tauri/main/api/agent-sessions.js')).namespace;
        const target={kind:'tauritavern.modelTarget',mode:'cc',id:'Offline-Case',name:'Demo target',
            api:'custom_openai_responses',model:'fixture-model','api-url':'https://replay.invalid/v1',
            secretRef:{key:'api_key_custom',id:'fixture-ref'},adapterHints:{openaiResponsesMode:'websocket'}};
        const manager=ctx().extensionSettings.connectionManager??={};
        manager.modelTargets=[target];
        const initial={id:'in-app-assistant',model:{mode:'connectionRef',connectionRef:'old',modelId:'before'},
            preset:{mode:'ref',ref:{name:'Agent'}},tools:{allow:['other'],deny:[]},instructions:{agentSystemPrompt:'agent-only'}};
        let profile=json(initial),connection;
        const session={id:'sample_session',title:'隔离测试',createdAt:new Date().toISOString()};
        const history=['本次新问题','新的回答'.repeat(1050)].map((text,i)=>({
            seq:i+1,runId:'sample_run',createdAt:new Date(Date.now()+60000).toISOString(),
            message:{role:i?'assistant':'user',parts:[{type:'text',text}]},
        }));
        const writes=[];
        const safeInvoke=async(command,{dto}={})=>{
            switch(command) {
                case 'load_agent_session_profile': return {profile:json(profile)};
                case 'list_agent_sessions': return {sessions:[session],activeRuns:[]};
                case 'read_agent_session': {
                    assert.equal(dto.sessionId,session.id);
                    const page=history.filter(x=>x.seq<(dto.beforeSeq??Infinity));
                    return {session,messages:page.slice(-dto.limit),lastSeq:history.length,
                        nextBeforeSeq:page.length>dto.limit?page.at(-dto.limit).seq:null,
                        activeRun:fixer?{sessionId:session.id,runId:'fix_run',createdAt:new Date().toISOString()}:null};
                }
                case 'load_llm_connection': return {connection:connection?.id===dto.connectionId?json(connection):null};
                case 'save_llm_connection': writes.push('connection');connection=json(dto.connection);return {};
                case 'save_agent_session_profile': writes.push('profile');profile=json(dto.profile);return {};
                default: assert.fail('unexpected IPC '+command);
            }
        };
        const previous=api.llmConnections;
        try {
            installLlmConnectionsApi({safeInvoke});
            const sessions=createAgentSessionsApi({safeInvoke});
            const shared=createConnections({context:ctx,api:{agent:{sessions},llmConnections:api.llmConnections}});
            const page=await shared.view();
            assert.equal(page.choices.length,1);
            assert.equal(page.choices[0].disabled,false);
            assert.equal(page.ready,false);
            assert.deepEqual(writes,[]);
            await page.apply(0);
            assert.deepEqual(writes,['connection','profile']);
            assert.deepEqual(profile,{...initial,model:{mode:'connectionRef',connectionRef:'model-target-offline-case',modelId:'fixture-model'}});
            assert.deepEqual(json(await shared.summary()),{profileConfigured:true,targetCount:1,selectableCount:1,
                connectionStored:true,bindingResolved:true,directorReady:true,canSelect:true,nativeSettingsAvailable:true});
            assert.deepEqual(generated,[]);
            const send=await shared.begin(new w.AbortController().signal);
            const messages=[{role:'user',content:'synthetic director only'}];
            assert.equal(await send({messages,tokens:256,sample:{top_p:0.7}}),'A replayed reply.');
            assert.deepEqual(generated,[{url:'/api/backends/chat-completions/generate',payload:{
                type:'quiet',stream:false,n:1,messages,max_tokens:256,top_p:0.7,
                chat_completion_source:'custom',model:'fixture-model',custom_api_format:'openai_responses',
                custom_url:'https://replay.invalid/v1',secret_id:'fixture-ref',custom_openai_responses_websocket:true,
            }}]);
            await checkMemory({load,w,path,api,sessions,shared,generated,profile});
            manager.modelTargets=[];
            await assert.rejects(send({messages,tokens:256}),/目标已不存在/);
            assert.equal(generated.length,2);
            assert.deepEqual(writes,['connection','profile']);
            const {proxies}=getModule('scripts/openai.js').namespace;
            proxies.push({name:'Fixture route',url:'https://proxy.invalid',password:'fake-password'});
            manager.modelTargets=[{kind:target.kind,mode:'cc',id:'proxied',name:'Proxied',api:'deepseek',
                model:'other-fixture',proxy:'Fixture route'}];
            const proxied=await shared.view();
            assert.doesNotMatch(JSON.stringify(proxied),/proxy.invalid|fake-password/);
            await proxied.apply(0);
            const runProxy=await shared.begin(new w.AbortController().signal);
            await runProxy({messages,tokens:512,defaults:true});
            assert.deepEqual(generated[2].payload,{type:'quiet',stream:false,n:1,messages,max_tokens:512,
                chat_completion_source:'deepseek',model:'other-fixture',
                reverse_proxy:'https://proxy.invalid',proxy_password:'fake-password'});
            proxies.pop();
            await assert.rejects(runProxy({messages,tokens:512}),/代理/);
            assert.equal(generated.length,3);
            assert.equal(ctx().characters[ctx().characterId].avatar,second.avatar);
            assert.equal(read().oai_settings.preset_settings_openai,presets.items[0].name);
            manager.modelTargets=[target];
            await (await shared.view()).apply(0);
            const {FIX_TOOL,CHECK_TOOL,toolId}=(await load(path('catalog.js'))).namespace;
            profile.tools.allow.push(toolId(FIX_TOOL),toolId(CHECK_TOOL));
            history.push({seq:3,runId:'fix_run',message:{role:'user',parts:[{type:'text',text:'修第2到4楼的格式'}]}});
            const {createCorrections}=(await load(path('correction/index.js'))).namespace;
            fixer=createCorrections({api:{agent:{sessions}},context:ctx,host:tt,busy:()=>tt.isGenerating(),connections:shared});
            await checkCorrection({fixture,tt,w,ctx,callback:callbacks.get(FIX_TOOL),inspect:callbacks.get(CHECK_TOOL),generated,service:fixer,
                runId:'fix_run',sessionId:session.id});
        } finally {api.llmConnections=previous;}
        assert.deepEqual(errors,[]);
    } finally {
        fixer?.dispose();
        app?.dispose();
        await w.happyDOM.close();
    }
});

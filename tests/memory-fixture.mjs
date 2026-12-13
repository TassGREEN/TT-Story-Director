import {connectionFixture} from './connection-fixture.mjs';
import {SUMMARY_TOOL,READ_TOOL,toolId,registerTools} from '../catalog.js';
import {createDiagnostics} from '../diagnostics.js';
import {createSessionMemory} from '../memory/index.js';

export const at=n=>new Date(1700000000000+n*1000).toISOString();
export function message(seq,runId,role,...parts) {
    return {seq,runId,createdAt:at(seq),message:{role,parts:parts.map(p=>typeof p==='string'?{type:'text',text:p}:p)}};
}
export function fixture(t) {
    const f=connectionFixture();
    const rooms=new Map(),blobs=new Map(),json=new Map(),events=[],notifications=[],reads=[],callbacks=new Map();
    const controller=new AbortController();
    const sessionKey='tt-workbench/assistant/memory.md';
    const name=({namespace,table,key})=>[namespace,table,key].join('/');
    const store={
        listBlobKeys:async({namespace,table})=>[...blobs.keys()].filter(k=>k.startsWith(namespace+'/'+table+'/')).map(k=>k.split('/').pop()),
        getBlob:async options=>new Blob([blobs.get(name(options))]),
        setBlob:async options=>blobs.set(name(options),new TextDecoder().decode(options.data)),
        tryGetJson:async options=>json.has(name(options))?{found:true,value:structuredClone(json.get(name(options)))}:{found:false},
        setJson:async options=>json.set(name(options),structuredClone(options.value)),
    };
    function room(id,title=id) {
        const data={session:{id,title,createdAt:at(0),lastUsedAt:null},messages:[]};
        rooms.set(id,data);
        return data;
    }
    function turn(data,question='用户说明',answer='助手答复') {
        const seq=data.messages.length+1,runId='run_'+seq;
        data.messages.push(message(seq,runId,'user',question),message(seq+1,runId,'assistant',answer));
        data.session.lastUsedAt=at(seq);
        return runId;
    }
    f.profile.tools.allow.push(toolId(SUMMARY_TOOL),toolId(READ_TOOL));
    const sessions=f.api.agent.sessions;
    sessions.list=async()=>({sessions:[...rooms.values()].map(r=>structuredClone(r.session)),activeRuns:structuredClone(f.activeRuns)});
    sessions.read=async({sessionId,beforeSeq=Infinity,limit})=>{
        reads.push({sessionId,beforeSeq,limit});
        const {messages,session}=rooms.get(sessionId);
        const before=messages.filter(m=>m.seq<beforeSeq);
        const visible=before.slice(-limit);
        return structuredClone({session,messages:visible,lastSeq:messages.at(-1)?.seq??0,
            nextBeforeSeq:before.length>limit?visible[0].seq:null,activeRun:f.activeRuns.find(r=>r.sessionId===sessionId)??null});
    };
    f.api.extension={store};
    f.api.agent.tools={register:async(def,run)=>callbacks.set(def.name,run)};
    const options={api:f.api,connections:f.connections,busy:()=>f.busy,notify:message=>notifications.push(message)};
    const memory=createSessionMemory(options);
    const app=createDiagnostics({...f.options,getMode:()=>'full',sessionMemory:memory,onEvent:e=>events.push(e),
        approve:()=>assertUnexpected(),loadWorld:async()=>null,loadPower:async()=>null});
    function assertUnexpected(){throw Error('unexpected approval');}
    const tools=registerTools(f.api,app.execute);
    const caller=room('sender','当前会话');
    const other=room('elsewhere','另一会话');
    const meta={source:'agent',target:{kind:'session',sessionId:caller.session.id},signal:controller.signal,runId:'run_now'};
    f.activeRuns.push({sessionId:caller.session.id,runId:meta.runId});
    const run=(name,args={},overrides={})=>callbacks.get(name)(args,{...meta,...overrides});
    const setSince=async n=>store.setJson({namespace:'tt-workbench',table:'assistant',key:'options',value:{autoSince:Date.parse(at(n))}});
    const raw=()=>blobs.get(sessionKey)??'';
    t.after(()=>{controller.abort();memory.dispose();app.dispose();});
    return Object.assign(f,{rooms,blobs,json,events,notifications,reads,store,sessionKey,room,turn,sessions,app,tools,caller,
        other,meta,controller,run,raw,setSince,memory,memoryOptions:options});
}

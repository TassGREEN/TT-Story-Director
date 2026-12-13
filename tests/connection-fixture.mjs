// Isolated substitute for TT's target helpers. tests/tt-host.mjs also exercises
// the real helper and ChatCompletionService in the offline Web Host.
import {createConnections} from '../connections.js';

export const modelTargetConnectionRef=t=>'model-target-'+t.id.toLowerCase();
export const listSavedModelTargets=ctx=>structuredClone(ctx.extensionSettings.connectionManager.modelTargets);
export const modelBindingFromTarget=t=>({mode:'connectionRef',connectionRef:modelTargetConnectionRef(t),modelId:t.model});
export const buildLlmConnectionFromModelTarget=t=>({
    schemaVersion:1,kind:'tauritavern.llmConnection',id:modelTargetConnectionRef(t),displayName:t.name,
    provider:{chatCompletionSource:t.api,...(t.format?{customApiFormat:t.format}:{})},
    endpoint:{baseUrl:t.url,sourceSpecific:t.specific??{}},auth:{secretRef:t.secretRef},
    routing:t.proxy?{reverseProxy:{preset:t.proxy}}:{},adapterHints:t.hints??{},
});
export const helper={listSavedModelTargets,modelTargetConnectionRef,modelBindingFromTarget,buildLlmConnectionFromModelTarget};

export function connectionFixture() {
    const targets=[
        {id:'first',name:'目标甲',api:'custom',format:'openai_compat',url:'https://fixture.invalid/v1',
            model:'model-A',secretRef:{key:'custom',id:'reference-A'}},
        {id:'second',name:'目标乙',api:'deepseek',model:'model-B',secretRef:{key:'deepseek',id:'reference-B'}},
    ];
    const state={targets,activeRuns:[],busy:false,saves:[],calls:[],proxies:[],
        profile:{id:'in-app-assistant',model:modelBindingFromTarget(targets[0]),preset:{mode:'ref',ref:{name:'Agent'}},
            instructions:{agentSystemPrompt:'system text'},tools:{allow:['some-tool'],deny:[]},workspace:{visibleRoots:['work']}},
        records:new Map(targets.map(t=>[modelTargetConnectionRef(t),buildLlmConnectionFromModelTarget(t)])),
    };
    const profile={
        load:async()=>({profile:structuredClone(state.profile)}),
        save:async next=>{
            state.saves.push(structuredClone(next));
            const ref=next.model.connectionRef;
            const target=targets.find(t=>modelTargetConnectionRef(t)===ref);
            state.records.set(ref,buildLlmConnectionFromModelTarget(target));
            state.profile=structuredClone(next);
        },
    };
    const api={agent:{sessions:{profile,list:async()=>({sessions:[],activeRuns:state.activeRuns})}},
        llmConnections:{load:async id=>({connection:structuredClone(state.records.get(id))})}};
    const ctx={extensionSettings:{connectionManager:{modelTargets:targets}},
        ChatCompletionService:{async sendRequest(payload,extract,signal) {
            state.calls.push({payload,extract,signal});
            return {content:'fixture text'};
        }}};
    const options={api,context:()=>ctx,busy:()=>state.busy,loadTargets:async()=>helper,loadOpenAI:async()=>({proxies:state.proxies})};
    return Object.assign(state,{api,ctx,connections:createConnections(options),options});
}

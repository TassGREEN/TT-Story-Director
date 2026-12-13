import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { consume } from './client.js';
import { exchange } from './transport.mjs';

export function temporaryExtension() {
    const dir=mkdtempSync(join(tmpdir(),'tt-workbench-test-'));
    const link=join(dir,'runtime.link.json'),client=join(dir,'bridge','client.js');
    mkdirSync(join(dir,'bridge'));
    writeFileSync(client,'');
    writeFileSync(link,'{}');
    return {
        dir,link,
        read:()=>JSON.parse(readFileSync(link,'utf8')),
        dispose() {
            rmSync(link,{force:true});
            rmSync(client,{force:true});
            rmdirSync(join(dir,'bridge'));
            rmdirSync(dir);
        },
    };
}

export const simulatedRequest=(url,options)=>fetch(url,{
    ...options,headers:{...options.headers,origin:'http://tauri.localhost'},
});

export async function selfTest() {
    const fixture=temporaryExtension();
    const signal=AbortSignal.timeout(4500);
    const call=exchange(fixture.dir,'tt_status',{},{signal});
    const page=async()=>{
        while(!fixture.read().key)await sleep(10,null,{signal});
        const ok=await consume(fixture.read(),{signal,request:simulatedRequest,
            execute:async(name,args,{source})=>({name,args,source,simulation:true})});
        assert.equal(ok,true);
    };
    try {
        const [result]=await Promise.all([call,page()]);
        assert.deepEqual(result,{name:'tt_status',args:{},source:'codex',simulation:true});
        assert.deepEqual(fixture.read(),{});
    } finally {
        await call.catch(()=>{});
        fixture.dispose();
    }
}

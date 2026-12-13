import test from 'node:test';
import assert from 'node:assert/strict';
import {createPreferences,PreferenceError} from '../bridge/preferences.js';
import {createBridge} from '../bridge/client.js';
import {createDiagnostics} from '../diagnostics.js';

const on='ttWorkbench:bridge:v1',key='ttWorkbench:bridge:mode:v1';
function memory(initial={}) {
    const data=new Map(Object.entries(initial));
    const store={
        getItem:k=>data.get(k)??null,
        setItem:(k,v)=>data.set(k,String(v)),
        removeItem:k=>data.delete(k),
    };
    return {data,store,create:()=>createPreferences({storage:()=>store})};
}
const start=(t,preferences,locks=null)=>{
    const client=createBridge({preferences,locks,execute:()=>assert.fail('no ticket'),request:async()=>Response.json({})});
    t.after(client.stop);
    if(preferences.enabled()) client.start();
    return client;
};

test('新安装默认关闭；首次开启只读；记住三个档位，关桥、重开并不会自动重新连接',async t=>{
    const f=memory();
    const p=f.create();
    assert.equal(p.enabled(),false);
    assert.equal(p.mode(),'read');
    assert.equal(f.data.size,0);
    assert.equal(start(t,p).mode,'off');
    p.setEnabled(true);
    const page=start(t,p);
    assert.equal(page.mode,'read');
    for(const mode of ['debug','full','debug','read','full']) {
        page.setMode(mode);
        const next=f.create();
        const newPage=start(t,next);
        assert.equal(newPage.mode,mode);
        assert.equal(next.mode(),mode);
        const diagnostics=createDiagnostics({getMode:()=>newPage.mode,getRememberedMode:next.mode,busy:()=>false});
        const status=await diagnostics.execute('tt_status',{}, {source:'codex'});
        assert.equal(status.bridgeMode,mode);
        assert.equal(status.rememberedMode,mode);
        diagnostics.dispose();
        newPage.stop();
    }
    p.setEnabled(false);
    page.stop();
    assert.equal(page.mode,'off');
    assert.equal(page.rememberedMode,'full');
    assert.throws(()=>page.setMode('debug'));
    const other=f.create();
    assert.equal(start(t,other).mode,'off');
    other.setEnabled(true);
    assert.equal(start(t,other).mode,'full');
    assert.deepEqual(Object.fromEntries(f.data),{[on]:'on',[key]:'full'});
});

test('旧开关缺档位或存储损坏：只读启动，不接受打包文件或未知档位授权',t=>{
    for(const value of [null,'','admin','FULL','full ','{"mode":"full"}']) {
        const f=memory({[on]:'on'});
        if(value!==null) f.data.set(key,value);
        const p=createPreferences({storage:()=>f.store,mode:'full'});
        assert.equal(start(t,p).mode,'read');
        assert.equal(f.store.getItem(key),value);
        assert.throws(()=>p.remember('admin'),TypeError);
    }
});

test('沿用砚台 0.3 的开关和权限键，原地更新不会擅自开启或降档',t=>{
    for(const enabled of [true,false]) for(const mode of ['read','debug','full']) {
        const f=memory({[key]:mode,...(enabled?{[on]:'on'}:{})});
        const page=start(t,f.create());
        assert.equal(page.mode,enabled?mode:'off');
        assert.equal(page.rememberedMode,mode);
    }
});

test('跨窗口同步与接管：待机窗口不能切档，接管时即使事件迟到也会读取上一个选择',async t=>{
    const f=memory({[on]:'on',[key]:'debug'});
    const a=f.create(),b=f.create();
    for(const k of [on,key,null]) assert.equal(b.relevant({key:k,storageArea:f.store}),true);
    assert.equal(b.relevant({key:'other',storageArea:f.store}),false);
    assert.equal(b.relevant({key,storageArea:{}}),false);
    const pending=Promise.withResolvers(),ready=Promise.withResolvers();
    let held=false;
    const locks={async request(name,opts,own) {
        if(held && opts.ifAvailable) return own(null);
        if(held){ready.resolve();await pending.promise;}
        held=true;
        try{return await own({name});} finally {held=false;pending.resolve();}
    }};
    const owner=start(t,a,locks),queued=start(t,b,locks);
    await ready.promise;
    assert(owner.receiving);
    assert(!queued.receiving);
    assert.throws(()=>queued.setMode('full'));
    owner.setMode('full');
    queued.syncMode();
    assert.equal(queued.mode,'full');
    owner.setMode('read');
    owner.stop();
    await pending.promise;
    await new Promise(resolve=>setImmediate(resolve));
    assert(queued.receiving);
    assert.equal(queued.mode,'read');
    queued.setMode('debug');
    assert.equal(a.mode(),'debug');
});

test('存储故障时不保留失效高权限：回到只读，连清除都失败就断开',t=>{
    for(const block of [false,true]) {
        const f=memory({[on]:'on',[key]:'full'});
        const p=f.create(),bridge=start(t,p);
        f.store.setItem=()=>{throw Error('quota');};
        if(block) f.store.removeItem=k=>{if(k===key) throw Error('blocked');f.data.delete(k);};
        assert.throws(()=>bridge.setMode('debug'),PreferenceError);
        assert.equal(bridge.mode,block?'off':'read');
        assert.equal(p.enabled(),!block);
        if(!block) {
            assert.equal(p.mode(),'read');
            assert.throws(()=>bridge.setMode('full'),PreferenceError);
            assert.equal(bridge.mode,'read');
        }
    }
    const p=createPreferences({storage:()=>{throw Error('unavailable');}});
    assert.equal(p.enabled(),false);
    assert.equal(p.mode(),'read');
    assert.throws(()=>p.setEnabled(true),PreferenceError);
});

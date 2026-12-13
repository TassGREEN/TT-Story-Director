import test from 'node:test';
import assert from 'node:assert/strict';
import {ID,LEGACY_ID,VERSION} from '../catalog.js';
import {createUpdater} from '../updater.js';

const current={remoteUrl:'https://github.com/TassGREEN/TT-Workbench.git',currentBranchName:'main',
    currentCommitHash:'a'.repeat(40),isUpToDate:false};
const updated={shortCommitHash:'b123456',isUpToDate:false};
const visible=()=>true;
function fixture({id=ID,scope='local',...overrides}={}) {
    const calls=[],states=[];
    const f={version:current,update:updated,allowed:true,safe:true,visible:true,calls,states};
    const manifest={display_name:'砚台 · TT 工作台',version:VERSION,css:'director/style.css'};
    const extensions={findExtension:key=>key===id?{name:key,enabled:true}:null,
        extensionTypes:{[id]:scope},getExtensionManifest:()=>manifest};
    const tt={getRequestHeaders:()=>({'Content-Type':'application/json','X-CSRF-Token':'fixture'})};
    const updater=createUpdater({
        id,tt,extensions,ready:async()=>f.safe,admin:async()=>f.allowed,
        flush:async()=>calls.push('flush'),reload:()=>calls.push('reload'),
        request:async(path,options)=>{
            const action=path.split('/').at(-1);
            calls.push(action);
            assert.equal(path,'/api/extensions/'+action);
            assert.equal(options.method,'POST');
            assert.deepEqual(options.headers,tt.getRequestHeaders());
            assert.deepEqual(JSON.parse(options.body),{extensionName:id,global:scope==='global'});
            if(action==='update') assert(!options.signal);
            const data=await f[action];
            return data instanceof Response?data:Response.json(data);
        },...overrides,
    });
    updater.subscribe(s=>states.push({...s,busy:updater.busy}));
    return Object.assign(f,{extensions,updater,run:(install=true)=>updater.run(install,()=>f.visible),
        last:()=>states.at(-1)});
}

test('打开设置不联网；仅检查、已最新及无改动回执均不刷新，重新点击才查最新状态',async()=>{
    const f=fixture();
    assert.deepEqual(f.calls,[]);
    await f.run(false);
    assert.equal(f.last().phase,'available');
    assert.deepEqual(f.calls,['version']);
    f.version={...current,isUpToDate:true};
    await f.run();
    assert.equal(f.last().phase,'latest');
    assert.deepEqual(f.calls,['version','version']);
    f.version=current;
    f.update={shortCommitHash:'aaaaaaa',isUpToDate:true};
    await f.run();
    assert.equal(f.last().phase,'latest');
    assert.deepEqual(f.calls,['version','version','version','update']);
    assert(!f.updater.installed);
});

test('仅更新正在运行的本地砚台或旧导演目录内的全局砚台；保存完成后才刷新',async()=>{
    for(const id of [ID,LEGACY_ID]) {
        const f=fixture({id,scope:id===ID?'local':'global'});
        if(id===LEGACY_ID) f.version={...current,remoteUrl:'https://github.com/TassGREEN/TT-Story-Director/'};
        await f.run();
        assert.deepEqual(f.calls,['version','update','flush','reload']);
        assert.equal(f.updater.installed,updated.shortCommitHash);
        assert.equal(f.last().busy,false);
    }
});

test('拒绝错误目录、重复启用的旧目录、未知范围和没有全局更新权限的安装',async()=>{
    const both=fixture({id:LEGACY_ID}),global=fixture({scope:'global'});
    both.extensions.findExtension=name=>({name,enabled:true});
    global.allowed=false;
    for(const f of [both,global,fixture({id:'third-party/TT-Workbench-copy'}),fixture({scope:'system'}),
        fixture({extensions:{}})]) {
        await f.run();
        assert.equal(f.last().phase,'error');
        assert.deepEqual(f.calls,[]);
    }
});

test('未托管、非官方来源或分支、版本信息缺失、请求错误均不会写入或泄露响应',async()=>{
    for(const patch of [{remoteUrl:'',currentCommitHash:'',isUpToDate:true},
        {remoteUrl:'https://github.com/TassGREEN/TT-Workbench.git/other'},
        {remoteUrl:'https://github.com/private/TT-Workbench'},
        {remoteUrl:'https://private@github.com/TassGREEN/TT-Workbench'},
        {remoteUrl:'https://github.com/TassGREEN/TT-Workbench?private'},
        {remoteUrl:'http://github.com/TassGREEN/TT-Workbench'},
        {currentBranchName:'dev'},{currentCommitHash:'abc'},{isUpToDate:0},
        new Response('private',{status:403}),new Response('private',{status:500}),new Response('private')]) {
        const f=fixture();
        f.version=patch instanceof Response?patch:{...current,...patch};
        await f.run();
        assert.deepEqual(f.calls,['version']);
        assert.equal(f.last().phase,'error');
        assert.doesNotMatch(JSON.stringify(f.states),/private|https?:/);
    }
});

test('双击、切出设置、后台任务、权限和作用域变化均不能追加或错投原生写操作',async()=>{
    for(const change of [f=>f.visible=false,f=>f.safe=false,f=>f.safe=null,f=>f.allowed=false,
        f=>f.extensions.extensionTypes[ID]='local',f=>f.extensions.findExtension=()=>null]) {
        const f=fixture({scope:'global'}),gate=Promise.withResolvers();
        f.version=gate.promise;
        const op=f.run();
        assert(f.updater.busy);
        await f.run();
        await f.run(false);
        change(f);
        gate.resolve(current);
        await op;
        assert.deepEqual(f.calls,['version']);
        assert(!f.updater.busy);
    }
});

test('提交后拒绝重复更新；离开时不刷新，重新打开只能应用已装版本',async()=>{
    const f=fixture(),gate=Promise.withResolvers(),started=Promise.withResolvers();
    f.update=gate.promise;
    const off=f.updater.subscribe(({phase})=>{if(phase==='updating') started.resolve();});
    const work=f.run();
    await started.promise;
    off();
    await f.run();
    f.visible=false;
    gate.resolve(updated);
    await work;
    assert.equal(f.last().phase,'pending');
    const phases=[];
    const unsubscribe=f.updater.subscribe(({phase})=>phases.push(phase));
    assert.deepEqual(phases,['pending']);
    await f.updater.run(false,visible);
    await f.updater.run(true,visible);
    unsubscribe();
    assert.deepEqual(f.calls,['version','update','flush','reload']);
});

test('原生更新冲突、失败、回执不明或哈希未变不误报成功，不重试也不刷新',async()=>{
    for(const response of [new Response('private',{status:409}),new Response('private',{status:500}),
        new Response('private'),{...updated,shortCommitHash:'unknown'},{...updated,shortCommitHash:'aaaaaaa'},
        {shortCommitHash:'b123456'},{...updated,isUpToDate:'false'},null]) {
        const f=fixture();
        f.update=response;
        await f.run();
        assert.deepEqual(f.calls,['version','update']);
        assert.equal(f.last().phase,'error');
        assert(!f.updater.installed && !f.updater.busy);
        assert.doesNotMatch(JSON.stringify(f.states),/private|unknown/);
    }
});

test('刷新前新任务或保存失败不丢草稿；手动刷新仍检查就绪状态，不再拉取',async()=>{
    for(const reason of ['during-update','during-flush','flush-failed','unknown']) {
        let reloads=0,checks=0,first=true;
        const f=fixture({ready:async()=>{
            if(++checks===2 && reason==='during-update') return false;
            if(checks===2 && reason==='unknown') throw Error('private');
            return f.safe;
        },flush:async()=>{
            if(!first) return;
            if(reason==='during-flush') f.safe=false;
            if(reason==='flush-failed') throw Error('private');
        },reload:()=>reloads++});
        await f.run();
        assert.equal(f.last().phase,'pending');
        assert.doesNotMatch(f.last().message,/private/);
        f.safe=false;
        await f.run();
        assert.equal(reloads,0);
        first=false;
        f.safe=true;
        await f.run();
        assert.equal(reloads,1);
        assert.deepEqual(f.calls,['version','update']);
    }
});

test('更新回执丢失后，新的提交只提示刷新，不重复写入也不擅自重载',async()=>{
    const f=fixture();
    f.update=new Response('broken');
    await f.run();
    assert.equal(f.last().phase,'error');
    f.version={...current,currentCommitHash:'b'.repeat(40),isUpToDate:true};
    await f.run(false);
    assert.deepEqual(f.calls,['version','update','version']);
    assert.equal(f.last().phase,'pending');
    assert.equal(f.updater.installed,'bbbbbbb');
    await f.run();
    assert.deepEqual(f.calls.slice(-2),['flush','reload']);
});

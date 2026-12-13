import test from 'node:test';
import assert from 'node:assert/strict';
import { ownExtensionName, createUpdater, remoteManifestUrl, manifestVersion, versionDisplay } from '../updater.js';

const modulePath='/scripts/extensions/third-party/TT-Story-Director/index.js';
const local={name:'third-party/TT-Story-Director',type:'local'};
const source='https://github.com/TassGREEN/TT-Story-Director';
const headers={'Content-Type':'application/json','X-CSRF-Token':'test'};
function mock(responses) {
    const calls=[];
    const fetchImpl=async (path,init)=>{
        calls.push({path,init});
        if (!responses.length) throw Error('Unexpected request');
        const data=responses.shift();
        return {ok:!data?.error,status:data?.error?400:200,
            json:async()=>data,text:async()=>data.error??''};
    };
    return {calls,updater:createUpdater({modulePath,getHeaders:()=>headers,fetchImpl})};
}
test('locates only the currently loaded extension',()=>{
    assert.equal(ownExtensionName(modulePath),local.name);
    assert.equal(ownExtensionName('/scripts/extensions/third-party/Custom%20Folder/index.js'),'third-party/Custom Folder');
    assert.throws(()=>ownExtensionName('/scripts/extensions/third-party/%2F/index.js'),/无效/);
    assert.throws(()=>ownExtensionName('/index.js'),/无法识别/);
});
test('checks the native version API and uses the discovered local scope',async()=>{
    const {calls,updater}=mock([[local],{isUpToDate:false,currentCommitHash:'abcdef1',currentBranchName:'main',remoteUrl:source},{version:'1.5.1'},{version:'1.6.0'}]);
    const result=await updater.check();
    assert.equal(result.isUpToDate,false);
    assert.equal(result.currentCommitHash,'abcdef1');
    assert.equal(result.installedVersion,'1.5.1');
    assert.equal(result.remoteVersion,'1.6.0');
    assert.equal(calls[3].path,'https://raw.githubusercontent.com/TassGREEN/TT-Story-Director/main/manifest.json');
    assert.equal(calls[3].init.headers,undefined);
    assert.equal(calls[3].init.credentials,'omit');
    assert.equal(calls[1].path,'/api/extensions/version');
    assert.deepEqual(JSON.parse(calls[1].init.body),{extensionName:'/TT-Story-Director',global:false});
    assert.deepEqual(calls[1].init.headers,headers);
});
test('pull works without a version request and selects global scope correctly',async()=>{
    const {calls,updater}=mock([[{...local,type:'global'}],{isUpToDate:false,shortCommitHash:'1234567'},{version:'1.6.0'}]);
    const result=await updater.pull();
    assert.deepEqual(result,{isUpToDate:false,shortCommitHash:'1234567',installedVersion:'1.6.0'});
    assert.deepEqual(calls.map(c=>c.path),['/api/extensions/discover','/api/extensions/update','/scripts/extensions/third-party/TT-Story-Director/manifest.json']);
    assert.equal(JSON.parse(calls[1].init.body).global,true);
});
test('refuses an unknown extension instead of updating a different folder',async()=>{
    const {calls,updater}=mock([[{name:'third-party/other',type:'local'}]]);
    await assert.rejects(()=>updater.pull(),/未识别/);
    assert.equal(calls.length,1);
});
test('explains manual installation without falsely reporting up-to-date',async()=>{
    const {updater}=mock([[local],{isUpToDate:true,currentCommitHash:'',remoteUrl:''}]);
    await assert.rejects(()=>updater.check(),/缺少 Git 更新关联/);
});
test('reports a backend error without retrying',async()=>{
    const {calls,updater}=mock([[local],{error:'Extension source metadata is missing'}]);
    await assert.rejects(()=>updater.pull(),/metadata is missing/);
    assert.equal(calls.length,2);
});
test('handles native already-up-to-date and snake_case results',async()=>{
    const {updater}=mock([[local],{is_up_to_date:true,short_commit_hash:'1234567'},{version:'1.5.1'}]);
    assert.deepEqual(await updater.pull(),{isUpToDate:true,shortCommitHash:'1234567',installedVersion:'1.5.1'});
});

test('metadata requests only known upstream and safe ref, with no guessed versions',()=>{
    assert.equal(remoteManifestUrl(source+'/','main'),'https://raw.githubusercontent.com/TassGREEN/TT-Story-Director/main/manifest.json');
    assert.equal(remoteManifestUrl(source,'feature/test'),'https://raw.githubusercontent.com/TassGREEN/TT-Story-Director/feature%2Ftest/manifest.json');
    assert.equal(remoteManifestUrl('https://example.com/repo','main'),'');
    assert.equal(remoteManifestUrl(source,'../main'),'');
    assert.equal(manifestVersion({version:'<script>'}),'');
});
test('native update availability survives failure of optional remote metadata',async()=>{
    const {calls,updater}=mock([[local],{isUpToDate:false,currentCommitHash:'abcdef1',currentBranchName:'main',remoteUrl:source},{version:'1.5.1'},{error:'network'},{error:'proxy'}]);
    const result=await updater.check();
    assert.equal(result.isUpToDate,false);
    assert.equal(result.remoteVersion,'');
    assert.ok(calls[4].path.startsWith('/proxy/'));
    assert.equal(calls[4].init.headers,undefined);
});
test('native pull success survives an unreadable installed manifest',async()=>{
    const {updater}=mock([[local],{isUpToDate:false,shortCommitHash:'1234567'},{error:'missing'}]);
    assert.deepEqual(await updater.pull(),{isUpToDate:false,shortCommitHash:'1234567',installedVersion:''});
});
test('remote version, same-version commit, unknown version and pending reload are distinct',()=>{
    assert.deepEqual(versionDisplay({loaded:'1.5.1',installed:'1.5.1',remote:'1.6.0',upToDate:false}),{state:'available',text:'v1.6.0 可更新'});
    assert.equal(versionDisplay({loaded:'1.5.1',remote:'1.5.1',upToDate:false}).text,'v1.5.1 有新提交');
    assert.equal(versionDisplay({loaded:'1.5.1',upToDate:false}).text,'有更新 · 版本号未知');
    assert.equal(versionDisplay({loaded:'1.5.1',installed:'1.6.0',upToDate:true}).text,'v1.6.0 · 已安装 · 待刷新');
    assert.equal(versionDisplay({loaded:'1.5.1',installed:'1.5.1',upToDate:true}).text,'已是最新');
    assert.equal(versionDisplay({loaded:'1.5.1',downloaded:true}).state,'downloaded');
});

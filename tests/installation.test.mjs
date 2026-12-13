import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {ID,LEGACY_ID,VERSION,toolId} from '../catalog.js';
import {deferToPrimary,inspectPlugin} from '../diagnostics-plugins.js';
import {defaultInstallation} from '../bridge/transport.mjs';

const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const director={display_name:'故事导演 · 长线编排与代写',version:'1.6.0',js:'index.js',css:'style.css'};
function catalog(entries,disabled=[]) {
    return {
        extensionNames:Object.keys(entries),
        extensionTypes:Object.fromEntries(Object.keys(entries).map(id=>[id,'local'])),
        findExtension:name=>Object.hasOwn(entries,name)?{name,enabled:!disabled.includes(name)}:null,
        getExtensionManifest:id=>entries[id],
        enableExtension(){},disableExtension(){},
    };
}

test('发布包：清单、MCP 与代码版本一致，原生助手仍沿用既有工具 ID',()=>{
    assert.equal(VERSION,manifest.version);
    assert.equal(VERSION,pkg.version);
    assert.equal(pkg.repository,'github:TassGREEN/TT-Workbench');
    assert.equal(toolId('tt_status'),'extension/third-party/TT-Workbench:tt_status');
    assert.deepEqual(manifest.requires,[]);
    assert(!manifest.dependencies?.length);
});

test('旧目录原地升级可独立启动；新旧目录同时启用砚台时只启动标准目录的一份',()=>{
    const old=catalog({[LEGACY_ID]:manifest});
    assert.equal(deferToPrimary(old,LEGACY_ID),false);
    const both=catalog({[ID]:manifest,[LEGACY_ID]:manifest});
    assert.equal(deferToPrimary(both,LEGACY_ID),true);
    assert.equal(deferToPrimary(both,ID),false);
    assert.equal(deferToPrimary(catalog({[ID]:manifest,[LEGACY_ID]:manifest},[ID]),LEGACY_ID),false);
    assert.equal(deferToPrimary(catalog({[ID]:director,[LEGACY_ID]:manifest}),LEGACY_ID),false);
    assert.equal(inspectPlugin(both,ID).canToggle,false);
});

test('MCP 自动定位 TT 默认用户：独立版不认作桥，原地升级可用，两份都在时优先 TT-Workbench',async t=>{
    const temp=tmpdir();
    const app=await mkdtemp(join(temp,'tt-workbench-folders-'));
    t.after(async()=>{
        assert.equal(dirname(app),temp);
        assert.match(basename(app),/^tt-workbench-folders-[A-Za-z0-9]+$/);
        await rm(app,{recursive:true,force:true});
    });
    const root=join(app,'com.tauritavern.client','data','default-user','extensions');
    const primary=join(root,'TT-Workbench'),legacy=join(root,'TT-Story-Director');
    assert.equal(defaultInstallation(''),'');
    assert.equal(defaultInstallation(app),primary);
    await mkdir(legacy,{recursive:true});
    await writeFile(join(legacy,'index.js'),'');
    assert.equal(defaultInstallation(app),primary);
    await mkdir(join(legacy,'bridge'));
    await writeFile(join(legacy,'bridge','client.js'),'');
    assert.equal(defaultInstallation(app),primary);
    await writeFile(join(legacy,'director-dock.js'),'');
    assert.equal(defaultInstallation(app),legacy);
    await mkdir(join(primary,'bridge'),{recursive:true});
    await writeFile(join(primary,'bridge','client.js'),'');
    assert.equal(defaultInstallation(app),primary);
});

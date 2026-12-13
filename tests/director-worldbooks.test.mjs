import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorldSettings, mountedNames, readGlobalWorldbooks } from '../director/worldbooks.js';
import { makeMessages } from '../director/prompt.js';

const data={
    A:{entries:{0:{uid:0,comment:'常驻',constant:true,content:'设定 A'},1:{comment:'关键词',key:['桥'],content:'{{user}} 原始设定'},2:{disable:true,content:'禁止读取'},3:{content:'  '}}},
    B:{entries:[{content:'设定 B',constant:false}]},
    C:{entries:{0:{content:'未挂载的内容'}}},
};
function mock(names=['A','B']) {
    const calls=[];
    return {calls,provider:{names:()=>names,load:async name=>{calls.push(name);return data[name];}}};
}
test('默认关闭且不访问任何世界书接口',async()=>{
    const result=await readGlobalWorldbooks({names:()=>{throw Error('should not read')}},undefined);
    assert.deepEqual(result,{books:[],count:0,chars:0,missing:[]});
});
test('只读取当前全局挂载的启用条目，不执行宏',async()=>{
    const {provider,calls}=mock(['A','B','A']);
    const result=await readGlobalWorldbooks(provider,{mode:'all'});
    assert.deepEqual(calls,['A','B']);
    assert.equal(result.count,3);
    assert.equal(result.books[0].条目[1].正文,'{{user}} 原始设定');
    assert.ok(!JSON.stringify(result).includes('禁止读取'));
    assert.ok(!JSON.stringify(result).includes('未挂载的内容'));
});
test('指定书籍只读取挂载交集，报告未挂载选项',async()=>{
    const {provider,calls}=mock();
    const result=await readGlobalWorldbooks(provider,{mode:'selected',names:['C','B']});
    assert.deepEqual(calls,['B']);
    assert.deepEqual(result.missing,['C']);
    assert.equal(result.count,1);
});
test('没有仍挂载的选项时不回退为读取全部',async()=>{
    const {provider,calls}=mock();
    await assert.rejects(()=>readGlobalWorldbooks(provider,{mode:'selected',names:['C']}),/没有已勾选/);
    assert.equal(calls.length,0);
});
test('仅常驻模式忽略普通关键词条目',async()=>{
    const {provider}=mock();
    const result=await readGlobalWorldbooks(provider,{mode:'all',entries:'constant'});
    assert.equal(result.count,1);
    assert.equal(result.books[0].条目[0].正文,'设定 A');
});
test('资料过长停止，不返回截断后的文本',async()=>{
    await assert.rejects(()=>readGlobalWorldbooks({names:()=>['A'],load:async()=>({entries:[{content:'字'.repeat(12001)}]})},{mode:'all',limit:12000}),/超过/);
});
test('读取中全局挂载变化，不返回已经卸载的资料',async()=>{
    const active=['A'];
    await assert.rejects(()=>readGlobalWorldbooks({names:()=>active,load:async()=>{active.pop();return data.A;}},{mode:'all'}),/挂载发生变化/);
});
test('读取失败不伪装为无世界书；取消后不继续读取下一本',async()=>{
    await assert.rejects(()=>readGlobalWorldbooks({names:()=>['A'],load:async()=>{throw Error('disk');}},{mode:'all'}),/disk/);
    const calls=[];
    let aborted=false;
    await assert.rejects(()=>readGlobalWorldbooks({names:()=>['A','B'],load:async name=>{calls.push(name);aborted=true;return data[name];}},{mode:'all'},{throwIfAborted(){if(aborted)throw Error('cancel');}}),/cancel/);
    assert.deepEqual(calls,['A']);
});
test('损坏配置不意外开启，挂载名单必须来自真实接口',()=>{
    assert.deepEqual(normalizeWorldSettings({mode:'unknown',names:['A','A',null],limit:-1}),{mode:'off',names:['A'],entries:'enabled',limit:30000});
    assert.throws(()=>mountedNames({names:()=>undefined}),/尚未加载/);
});
test('导演四种任务均收到世界书参考，默认关闭时不添加资料',()=>{
    const opts={actor:'玩家',direction:'故事',rules:{},agreedRounds:2},template={prefix:[],suffix:[]};
    const books=[{世界书:'A',条目:[{正文:'{{user}} 设定'}]}];
    for(const kind of ['discuss','plan','schedule','compose']) {
        const base=makeMessages(kind,opts,[],[],template);
        const added=makeMessages(kind,opts,[],[],template,undefined,books);
        assert.equal(added.length,base.length+1);
        const lore=added.find(m=>m.content.startsWith('作者选定的全局世界书'));
        assert.equal(lore.role,'user');
        assert.ok(lore.content.includes('{{user}} 设定'));
        assert.equal(added.at(-1).content,base.at(-1).content);
    }
});

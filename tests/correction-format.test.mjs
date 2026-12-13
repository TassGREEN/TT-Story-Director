import assert from 'node:assert/strict';
import test from 'node:test';
import {selectFloors,options,userIntent,roleReply} from '../correction/targets.js';
import {protect,localFormat,restore,referenceShape} from '../correction/format.js';
import {prepare} from '../correction/plan.js';

const role=mes=>({mes,is_user:false});
const chat=Array.from({length:50},(_,i)=>role('楼层'+i));
const solve=text=>{
    const doc=protect(text);
    return restore(doc,localFormat(doc),'format');
};
const quotes=[role('开场'),{is_user:true,mes:'用户'},role('旧回复'),{is_system:true,mes:'系统'},
    role('新回复'),{is_user:true,mes:'等待中'}];

test('酒馆楼号从零开始，按原索引、列表、区间、最近几条选取，不按画面中气泡重新编号',()=>{
    for(const [input,ids] of [[0,[0]],['第０楼',[0]],['#2、4, #2',[2,4]],['第零楼至第四楼',[0,2,4]],
        ['最新',[4]],['latest',[4]],['上条回复',[4]],['last:2',[2,4]],['最近三条回复',[0,2,4]]])
        assert.deepEqual(selectFloors(quotes,input).ids,ids);
    assert.deepEqual(selectFloors(quotes,'0-5').skipped,[1,3,5]);
    for(const v of ['',' #1','3','6','7-8','2,1','4-2','-1','1.5','last:4','最近0条','全部','2.','2,,4','13楼修一下'])
        assert.throws(()=>selectFloors(quotes,v));
    assert.throws(()=>selectFloors(chat,'0-6'),/最多/);
    assert.throws(()=>selectFloors(chat,'0-999999'),/跨度/);
    for(const msg of [{is_user:true},{is_system:true},{role:'user'},{is_hidden:true},{role:'tool'},
        {tool_calls:[{}]},{extra:{isSmallSys:true}},{extra:{type:'narrator'}},{mes:''}])
        assert.equal(roleReply({mes:'不能动',...msg}),false);
});

test('默认格式；无效类型、脚本要求、缺失要求、无效或被校正的参考楼均被拒绝',()=>{
    assert.equal(options(quotes,{floors:'latest'}).mode,'format');
    for(const extra of [{mode:'constructor'},{mode:'custom'},{instruction:'{{user}}'},{instruction:'x'.repeat(501)},
        {reference:1},{reference:4},{reference:55},{mode:'natural',reference:2}])
        assert.throws(()=>options(quotes,{floors:'4',...extra}));
});

test('直接操作必须与本轮用户意图、显式楼号和修改类别匹配；不把“修一下”中的一当楼号',()=>{
    const check=(text,floors,extra={})=>userIntent(text,'fix',chat,options(chat,{floors,...extra}));
    for(const [s,ids,opts] of [['修第37楼',37],['修一下第六楼的格式',6],['第 7 楼格式乱了，修一下，别改正文',7],
        ['修 #7 - #11','7-11'],['修37、39、41楼','37,39,41'],['把第37楼的对白改自然些，别动剧情',37,{mode:'dialogue'}],
        ['按第 8 楼的格式修第 9 楼',9,{reference:8}],['修最新回复的格式','latest'],['整理最近三条的格式','last:3'],
        ['帮我润色第37楼',37,{mode:'natural'}],['把第3楼的“这里”改成“那里”',3,{mode:'custom',instruction:'用那里替换这里'}]])
        assert.doesNotThrow(()=>check(s,ids,opts),s);
    for(const [s,ids,opts] of [['修一下第2楼',1],['修复最近3条的格式',3],['参考12楼重写第3楼',12],['修第4楼',5],
        ['修第 37 楼的格式',37,{mode:'natural'}],['不要改第4楼',4],['示例：修第4楼',4],
        ['只看看第7楼格式，不要修',7],['修第3楼和第9楼','3,5,9'],['第3楼讲了什么',3],
        ['修第 12 楼',12,{reference:14}],['给我一份修第 12 楼的草稿',12],['撤销第 4 楼的修改',4]])
        assert.throws(()=>check(s,ids,opts),undefined,s);
    userIntent('撤销刚才的校正','undo',chat,{ids:[1,3]});
    assert.throws(()=>userIntent('撤销第1楼的修改','undo',chat,{ids:[1,3]}));
});

test('按楼直接写入前核实整批：段落序号、引文和询问不是目标，不能漏改、错改或撤错楼',()=>{
    const check=(text,floors,extra={})=>userIntent(text,'fix',chat,options(chat,{floors,...extra}));
    check('按第35楼的格式修第37、39楼，第一句换行','37,39',{reference:35});
    check('以第35楼作为参考，修第37楼的第二段格式',37,{reference:35});
    check('用第35楼的格式修第37楼',37,{reference:35});
    check('把第37楼修成第35楼那样的格式',37,{reference:35});
    check('修第37楼的错别字，别改格式',37,{mode:'proofread'});
    assert.throws(()=>check('按第35楼的格式修第37楼',37));
    assert.throws(()=>check('修第37楼的对白格式',37,{mode:'dialogue'}));
    assert.throws(()=>check('第37楼修一下，别润色',37,{mode:'natural'}));
    check('修第37楼，第一段排版错了',37);
    check('修第37楼的“第3楼”这句的格式',37);
    check('修最近三条回复的格式','last:3');
    check('修上一楼的格式','latest');
    for(const [s,ids] of [['修第37楼，第一段排版错了',1],['帮我修第37、39楼',37],['修第37-39楼','37,39'],
        ['修最近三条回复的格式','latest'],['修第37楼的“第3楼”这句的格式',3],['请告诉我怎么修第37楼',37],
        ['第37楼格式能修吗',37],['“修第37楼”这个操作怎么用',37],['先给我修第37楼的方案',37]])
        assert.throws(()=>check(s,ids),undefined,s);
    assert.throws(()=>userIntent('修第1、2楼','fix',quotes,options(quotes,{floors:2})));
    userIntent('修第1至4楼','fix',quotes,options(quotes,{floors:'2,4'}));
    userIntent('撤销第2、4楼的校正','undo',quotes,{ids:[2,4]});
    userIntent('撤销第二楼的校正','undo',quotes,{ids:[2]});
    assert.throws(()=>userIntent('撤销第二楼的校正','undo',quotes,{ids:[4]}));
    assert.throws(()=>userIntent('撤销第2、4楼的校正','undo',quotes,{ids:[4]}));
});

test('能确定的标签错误本机修复，保护块原样留在正文外，保留换行和缩进，重复处理不再变化',()=>{
    const status='<UpdateVariable>\n<JSONPatch>[{"op":"replace","value":5}]</JSONPatch>\n</UpdateVariable>';
    const cases=[
        ['<game>沿桥走。','<game>沿桥走。</game>'],
        ['<story>收到。<story>','<story>收到。</story>'],
        ['月亮。</正文>','<正文>月亮。</正文>'],
        ['<game><content>风。</game>','<game><content>风。</content></game>'],
        ['<story>风。</content>','<story>风。</story>'],
        ['＜正文＞雨。＜／正文＞','<正文>雨。</正文>'],
        ['<content>\n窗。\n</content','<content>\n窗。\n</content>'],
        ['<story>\n家。</story</story>','<story>\n家。</story>'],
        ['<div class="panel"><p>风。','<div class="panel"><p>风。</p></div>'],
        ['<details><summary>标题</summary>风。','<details><summary>标题</summary>风。</details>'],
        ['<game>街。\r\n  '+status+'\n<StatusPlaceHolderImpl/>','<game>街。</game>\r\n  '+status+'\n<StatusPlaceHolderImpl/>'],
    ];
    for(const [from,to] of cases) {
        assert.equal(solve(from),to,from);
        assert.equal(solve(to),to);
        const batch=prepare([role(from)],{mode:'format',ids:[0]});
        assert.equal(batch.request,null);
        assert.equal(batch.finish().get(0),to);
    }
});

test('点名参考楼时，单层缺失的正文外框可以原样补回，参考楼一个字也不搬过来',()=>{
    const story=[role('<正文>参考楼正文</正文>'),role('新的正文')];
    const plan=prepare(story,options(story,{floors:1,reference:0,instruction:'修复格式'}));
    assert.equal(plan.request,null);
    assert.equal(plan.finish().get(1),'<正文>新的正文</正文>');
    const styles=prepare(story,options(story,{floors:1,reference:0,instruction:'每句对白都另起一行'}));
    assert.equal(styles.request.messages.length,2);
    assert.doesNotMatch(JSON.stringify(styles.request.messages),/参考楼正文/);
});

test('只用目标楼可见内容；隐藏推理、状态、变量、代码、链接、宏和其他版本不交给模型',()=>{
    const privateParts=[
        '<think>私密推理</think>','<思维链>私密信息</思维链>','<script>私密脚本</script>','<!--私密注释-->',
        '<status>私密状态</status>','<details open><summary>状态栏</summary><details>私密折叠</details></details>',
        '<UpdateVariable><JSONPatch>私密数值</JSONPatch></UpdateVariable>','<% 私密模板 %>','{{a::{{私密宏}}}}',
        '\x60\x60\x60html\n私密代码\n\x60\x60\x60','<img src="私密图片"/>','[私密链接](https://example.invalid)',
    ];
    const protectedText=privateParts.join('\n')+'\n<content>只有目标句子。</content>';
    const target={...role(protectedText),swipes:['私密备选'],extra:{reasoning:'私密思考'},variables:{hidden:'私密数据'}};
    const story=[role('<story>私密参考正文和角色姓名。</story>'),{is_user:true,mes:'私密玩家内容'},target];
    const batch=prepare(story,{mode:'format',ids:[2],reference:0});
    const payload=JSON.stringify(batch.request.messages);
    assert.doesNotMatch(payload,/私密|example\.invalid|script|思维链|JSONPatch/);
    assert.match(payload,/只有目标句子/);
    assert.match(payload,/<story>…<\/story>/);
    const updated=batch.finish(JSON.stringify({replies:[{floor:2,edits:[
        {before:'<content>',after:'<story>'},{before:'</content>',after:'</story>'}]}]}));
    assert.equal(updated.get(2),protectedText.replaceAll('content','story'));
    assert.equal(referenceShape(protect('<content>“这里的字不能泄漏。”</content>')),'<content>“…”</content>');
    assert.equal(referenceShape(protect('<game>残缺的参考楼')),'');
});

test('残缺的敏感区、空白或只有变量的楼层宁可不修',()=>{
    for(const mes of ['<think>隐藏','秘密</think>正文','<script>文本','<UpdateVariable>变量','<%脚本','{{宏',
        '<details><summary>状态栏</summary>值未闭合','\x60\x60\x60html\n文本','⟦0·保留⟧','\0','<status>只有状态</status>'])
        assert.throws(()=>prepare([role(mes)],{mode:'format',ids:[0]}),undefined,mes);
});

test('本地与模型合为一批；要求精确锚点，禁止跨楼、重叠、漏楼和改字，任何一项失败均无结果',()=>{
    const batch=prepare([role('<正文>小巷'),role('两次两次。'),role('因此。')],{mode:'format',ids:[0,1,2]});
    const patch=(floor,before,after)=>({floor,edits:[{before,after}]});
    const a=patch(1,'两次两次。','“两次两次。”'),b={floor:2,edits:[]};
    const apply=replies=>batch.finish(JSON.stringify({replies}));
    assert.deepEqual([...apply([b,a])],[[0,'<正文>小巷</正文>'],[1,'“两次两次。”']]);
    assert.deepEqual([...batch.finish('<think>模型隐藏内容</think>\n\x60\x60\x60json\n'+JSON.stringify({replies:[a,b]})+'\n\x60\x60\x60')],[...apply([a,b])]);
    for(const bad of [[a],[a,a],[a,b,b],[a,{...b,floor:0}],[a,{...b,extra:'wrong'}],[a,{...b,floor:'2'}],
        [patch(1,'两次','“两次”'),b],[patch(1,'小巷','“小巷”'),b],[a,patch(2,'因此。','故事被改变。')],
        [a,patch(2,'因此。','<story>因此。')],[a,{floor:2,edits:[{before:'因此',after:'因'},{before:'此。',after:'。'}]}]])
        assert.throws(()=>apply(bad),undefined,JSON.stringify(bad));
    for(const bad of [undefined,'','不是 JSON','{"replies":[','{"replies":[]}','<think>不完整'])
        assert.throws(()=>batch.finish(bad));
});

test('任意模式拒绝新脚本、宏、命令、图片链接、未知标签以及移动、重复或丢失保护块',()=>{
    const doc=protect('山风<status>不可见</status>来了。');
    const key=doc.vault[0].key;
    for(const s of ['<script>x</script>','<img src=x>','{{user}}','<%x%>','\n/run malicious','[x](https://x.invalid)',
        '<unknown>新增</unknown>','\x60script\x60','\u202e','<div onclick="x">','\x60\x60\x60js'])
        for(const mode of ['format','natural','custom']) assert.throws(()=>restore(doc,doc.text+s,mode));
    for(const mode of ['format','dialogue']) {
        assert.throws(()=>restore(doc,'山风来了。',mode));
        assert.throws(()=>restore(doc,doc.text+key,mode));
    }
    assert.throws(()=>restore(doc,key+'山风来了。','format'));
    assert.throws(()=>restore(doc,key+'山风来了。','dialogue'));
    assert.throws(()=>restore(doc,doc.text.replace('风','雨'),'format'));
    assert.throws(()=>restore(doc,'<p>'+doc.text+'</p>','proofread'));
    assert.equal(restore(doc,doc.text.replace('山风','晚风'),'natural'),'晚风<status>不可见</status>来了。');
});

test('分类使用不同规则；单次只带目标楼和指定要求，长文不截断、不拆单追加收费',()=>{
    for(const [mode,desc] of [['proofread','错别字'],['dialogue','口吻'],['natural','机械感'],['concise','删重复'],['custom','点名']]) {
        const plan=prepare([role('隔壁的故事'),role('原句和标点。')],{mode,ids:[1],instruction:'只看第一个句子'});
        assert.match(plan.request.messages[0].content,new RegExp(desc));
        assert.match(plan.request.messages[1].content,/只看第一个句子/);
        assert.doesNotMatch(JSON.stringify(plan.request),/隔壁的故事/);
    }
    assert.throws(()=>prepare([role('长'.repeat(32001))],{mode:'natural',ids:[0]}),/32,000/);
});

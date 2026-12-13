import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectReplies} from '../correction/inspection.js';
import {HELPER,TEMPLATE,inspectPlugin} from '../diagnostics-plugins.js';
import {inspectionIntent,userIntent,options} from '../correction/targets.js';
import {formatWarnings} from '../diagnostics-summaries.js';

function expose(t,objects) {
    for(const [name,value] of Object.entries(objects)) {
        const old=Object.getOwnPropertyDescriptor(globalThis,name);
        Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
        t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
    }
}
const fixtures=()=>{
    const rule={script_name:'私密-状态栏',source:{ai_output:true},destination:{display:true,prompt:false},
        find_regex:'/(a+)+$/gi',replace_string:'私密替换文本',enabled:true};
    const settings={disabledExtensions:[],tavern_helper:{render:{enabled:true,depth:2,depth_ignore_hidden:true}},
        preset_allowed_regex:{openai:['当前私密预设']},variables:{global:{secretGlobal:'全局私密'}}};
    const fences='\x60\x60\x60';
    const ctx={extensionSettings:settings,getPresetManager:()=>({apiId:'openai',getSelectedPresetName:()=>'当前私密预设'}),
        characters:[{avatar:'私密角色.png'}],characterId:0,chatMetadata:{variables:{secretLocal:'私密聊天值'}},
        chat:[{mes:'<story>私密内容。\n<StatusPlaceHolderImpl/>\n'+fences+'html\n<body><% if (getvar("secretMessage.flag")) { %>私密<% } %></body>\n'+fences,
            swipe_id:1,variables:[{secretMessage:{}},{secretMessage:{flag:false}}],is_ejs_processed:[false,true]},
            {is_user:true,mes:'私密玩家'},{is_system:true,mes:'私密系统'},
            {mes:'<story>私密故事。</story><%= getvar("secretLocal") %><%- getvar("secretGlobal") %><%= getvar("missingKey") %>'}]};
    return {ctx,settings,rule};
};
const features={enabled:true,render_enabled:true,depth_limit:1,code_blocks_enabled:false,raw_message_evaluation_enabled:false};
const deny=/私密|secret|missingKey|javascript:|https?:|<%|<story|<body|StatusPlaceHolder|find_regex|replace_string|\.png|\(a\+\)/i;

test('插件运行标记不调用接口；按楼才读三组规则及模板开关，而非重放脚本',t=>{
    const {ctx,rule}=fixtures();
    let hits=0;
    const calls=[];
    const forbidden=()=>{hits++;throw Error('私密-不许调用');};
    const helper={getTavernRegexes({type}) {calls.push(type);return [rule];},isCharacterTavernRegexesEnabled:()=>true,
        formatAsTavernRegexedString:forbidden,getVariables:forbidden,replaceTavernRegexes:forbidden,getScriptTrees:forbidden};
    const ejs={getFeatures() {calls.push('features');return features;},get initialVariables(){return forbidden();},
        allVariables:forbidden,prepareContext:forbidden,evalTemplate:forbidden,saveVariables:forbidden,refreshWorldInfo:forbidden,
        compileTemplate:forbidden,getVariable:forbidden,setFeatures:forbidden};
    expose(t,{TavernHelper:Object.freeze(helper),EjsTemplate:Object.freeze(ejs),fetch:forbidden});
    const extensions={extensionNames:[HELPER,TEMPLATE],findExtension:name=>({name,enabled:true}),getExtensionManifest:()=>({})};
    for(const id of [HELPER,TEMPLATE]) assert.equal(inspectPlugin(extensions,id).marker,true);
    assert.deepEqual(calls,[]);
    const snapshot=JSON.stringify(ctx);
    const result=inspectReplies(ctx,[0,3]);
    assert.deepEqual([...calls].sort(),['character','features','global','preset']);
    assert.match(result[0].body,/排版标签.*缺少闭合.*有状态栏/);
    assert.match(result[0].helper,/最近 2 条非系统消息.*倒数第 3 条.*超出范围.*HTML/);
    assert.match(result[0].regex,/深度 2.*全局 1.*角色 1.*预设 1/);
    assert.match(result[0].template,/深度 3.*超出范围.*条件线索.*不处理代码块.*原文求值已关闭.*有处理标记.*均有同名路径/);
    assert.match(result[1].body,/未见明显错配.*未见常见状态栏/);
    assert.match(result[1].template,/在范围内.*3 个.*1 个未在/);
    assert.doesNotMatch(JSON.stringify(result),deny);
    assert.equal(hits,0);
    assert.equal(JSON.stringify(ctx),snapshot);
});

test('TT 显示深度忽略系统，酒馆助手最近 N 条与 EJS 最大深度 N 边界不同',t=>{
    const {ctx,rule,settings}=fixtures();
    const config={...features,depth_limit:0};
    expose(t,{TavernHelper:{getTavernRegexes:()=>[{...rule,max_depth:2}],isCharacterTavernRegexesEnabled:()=>true},
        EjsTemplate:{getFeatures:()=>config}});
    const render=settings.tavern_helper.render;
    render.depth=3;
    let [a,b]=inspectReplies(ctx,[0,3]);
    assert.match(a.helper,/在范围内/);
    assert.match(a.template,/上限 0.*超出范围/);
    assert.match(b.template,/上限 0.*在范围内/);
    render.depth_ignore_hidden=false;
    assert.match(inspectReplies(ctx,[0])[0].helper,/倒数第 4 条.*超出范围/);
    render.depth=0;config.depth_limit=-1;
    [a]=inspectReplies(ctx,[0]);
    assert.match(a.helper,/不限/);
    assert.match(a.template,/不限/);
    assert.match(a.regex,/全局 1/);
    render.enabled=false;config.render_enabled=false;
    [a]=inspectReplies(ctx,[0]);
    assert.match(a.helper,/渲染已关闭/);
    assert.match(a.template,/渲染关闭/);
});

test('按规则阶段、来源、深度与授权分组，仅报告候选位置与提示，不把空替换当成已命中',t=>{
    const {ctx,settings,rule}=fixtures();
    const global=[{...rule,source:{ai_output:false}},
        {...rule,destination:{display:false,prompt:true}},
        {...rule,destination:{display:false,prompt:false}},
        {...rule,min_depth:3},{...rule,max_depth:1},
        {...rule,script_name:'普通',min_depth:2,max_depth:2}];
    const per={global,character:[{...rule,replace_string:''}],preset:[{...rule,enabled:false}]};
    const helper={getTavernRegexes:({type})=>per[type],isCharacterTavernRegexesEnabled:()=>false};
    expose(t,{TavernHelper:helper});
    settings.preset_allowed_regex.openai=[];
    const regex=()=>inspectReplies(ctx,[0])[0].regex;
    assert.match(regex(),/全局 1、角色（未授权）、预设（未授权）.*第 2 条（只作用于提示）.*第 3 条（不在显示阶段）.*最小深度 3.*最大深度 1/);
    per.global=[];
    helper.isCharacterTavernRegexesEnabled=()=>true;
    settings.preset_allowed_regex.openai=['当前私密预设'];
    assert.match(regex(),/角色 1、预设 0.*角色第 1 条（空替换，可能隐藏）.*预设第 1 条（未启用）/);
    ctx.getPresetManager=()=>({apiId:'other'});
    assert.match(regex(),/无法核对当前预设/);
    per.global=Array(305).fill(rule);
    assert.match(regex(),/仅查前 300 条/);
    settings.disabledExtensions=['regex'];
    assert.match(regex(),/正则扩展已停用/);
    assert.doesNotMatch(regex(),deny);
});

test('模板变量只核对已有路径，不读 getter、其他版本、动态表达式、私有名或值',t=>{
    const {ctx,settings}=fixtures();
    let accessed=0;
    const alarm=()=>{accessed++;throw Error('私密内容');};
    const msg=ctx.chat[0];
    const store=msg.variables[1];
    Object.defineProperty(store,'unreadable',{get:alarm});
    Object.defineProperty(msg.variables,0,{get:alarm});
    Object.defineProperty(ctx.chatMetadata.variables,'unrelated',{get:alarm});
    Object.defineProperty(settings.variables.global,'unused',{get:alarm});
    msg.mes='<% if(getvar("unreadable") && getvar("secretMessage.flag")) { %>'+
        '<%= getvar("secretGlobal") %><% } %><%= getvar("secretLocal") %>'+
        '<%= getvar(dynamic()) %><%= getvar("__proto__.bad") %><%= getvar("constructor.name") %>'+
        '<%= getvar("missingKey") %><% left';
    expose(t,{EjsTemplate:{getFeatures:()=>features,allVariables:alarm,evalTemplate:alarm}});
    const report=inspectReplies(ctx,[0])[0].template;
    assert.match(report,/疑似模板分隔符未配对.*5 个.*2 个未在/);
    assert.doesNotMatch(report,/unreadable|__proto__|constructor|dynamic|missingKey|secret|私密/);
    assert.equal(accessed,0);
});

test('插件缺席、停用、抛错或正文过长：静态检查降级，不调用关闭的接口，不泄漏底层异常',t=>{
    const {ctx,settings}=fixtures();
    ctx.chat[0].mes='\x60\x60\x60html\n<body>私密';
    let report=inspectReplies(ctx,[0])[0];
    assert.match(report.body,/围栏可能未闭合/);
    assert.match(report.helper,/不可用/);
    assert.match(report.template,/不可用/);
    let calls=0;
    const bad=()=>{calls++;throw Error('https://private.invalid 私密信息');};
    expose(t,{TavernHelper:{getTavernRegexes:bad},EjsTemplate:{getFeatures:bad}});
    settings.disabledExtensions=[HELPER,TEMPLATE];
    report=inspectReplies(ctx,[0])[0];
    assert.match(report.helper,/已停用/);
    assert.match(report.template,/已停用/);
    assert.equal(calls,0);
    settings.disabledExtensions=[];
    ctx.chat[0].mes='私密'.repeat(33000);
    report=inspectReplies(ctx,[0])[0];
    assert.equal(calls,3); // Unapproved character rules are never read.
    assert.match(report.body,/过长/);
    assert.match(report.regex,/读取失败/);
    assert.doesNotMatch(JSON.stringify(report),deny);
    Object.defineProperty(globalThis,'EjsTemplate',{get:bad,configurable:true});
    Object.defineProperty(globalThis,'TavernHelper',{get:bad,configurable:true});
    inspectReplies(ctx,[0]);
    assert.equal(calls,3);
});

test('仅分类已有的两个插件前端告警，不传日志、原文、路径或无关异常',async()=>{
    let other=0;
    const warning=await formatWarnings({dev:{frontendLogs:{list:()=>[
        {level:'error',target:'3p:ST-Prompt-Template',message:'ReferenceError: privateKey is not defined'},
        {level:'warn',target:'3p:JS-Slash-Runner',message:'TypeError: https://private.invalid/sc.js:80'},
        {level:'warn',target:'3p:JS-Slash-Runner',message:'TypeError: 私密'},
        {level:'info',target:'3p:JS-Slash-Runner',message:'SyntaxError: 私密'},
        {level:'warn',target:'3p:other',message:'SyntaxError: 私密'},
    ]},backendLogs:{tail:()=>other++}}});
    assert.match(warning,/不一定来自本楼.*提示词模板 ReferenceError × 1.*酒馆助手 TypeError × 2/);
    assert.doesNotMatch(warning,/private|私密|https|SyntaxError|\.js|other/);
    assert.equal(other,0);
    assert.equal(await formatWarnings({}), '');
});

test('“第几楼怎么了”可以只查，不是写授权；引文、示例、禁止和错误楼号不可查',()=>{
    const chat=Array.from({length:40},()=>({mes:'正文'}));
    for(const [text,floors] of [['第37楼状态栏为什么没了',37],['帮我看看第37、39楼的排版','37,39'],
        ['查 37 和 39','37,39'],['最新回复格式崩了','latest'],['上一条怎么修格式','latest'],
        ['排查最近三条回复的格式，别改正文','last:3'],['第37楼排版错了',37],['第37楼模板没显示，为什么要改变量',37],
        ['只检查第37楼，不要改',37],['第37楼格式是不是需要修改',37],['看看第37楼的格式，不要校正',37],
        ['第37楼格式有问题，不改正文',37],['查第37楼的修改记录',37]]) {
        const opts=options(chat,{floors});
        assert.doesNotThrow(()=>inspectionIntent(text,chat,opts),text);
        assert.throws(()=>userIntent(text,'fix',chat,opts),undefined,text);
    }
    for(const text of ['“检查第37楼”这是什么意思','不要检查第37楼','检查第38楼','示例：查第37楼','第37楼是谁','看看第37和39楼']) {
        assert.throws(()=>inspectionIntent(text,chat,{ids:[37]}),undefined,text);
    }
});

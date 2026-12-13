import {el,div,row,text,spread,btn,search,heading,flag,empty,hint,appError} from './elements.js';

export async function pluginView(services,ui) {
    const run=(name,args={})=>services.diagnostics.execute(name,args,{source:'ui'});
    const items=div('plugin-list');
    const filter=search('搜索插件名或 ID',()=>render());
    const scope=el('select');
    scope.setAttribute('aria-label','插件范围');
    for(const label of ['全部','已启用','已停用','待检查']) scope.add(new Option(label,label));
    scope.onchange=()=>render();
    const count=flag('');
    const updated=hint('');
    let data=await run('tt_plugins');
    async function details(id) {
        try {
            const info=await run('tt_inspect',{id});
            const pair=(name,value)=>spread(text(name,'muted'),text(value,'detail-value'));
            const content=div('stack',text(info.id,'mono'),
                pair('版本',info.version||'未知'),pair('安装范围',({local:'当前用户',global:'全局',unknown:'未知'})[info.scope]),
                pair('入口加载',info.entry?'有完成标记':'无完成标记'),
                pair('运行接口',info.marker===null?'未设探针':info.marker?'已检测到':'未检测到'),
                pair('依赖插件',info.dependencies.join('、')||'无'),
                pair('依赖模块',info.requires.join('、')||'无'),
                ...info.issues.map(v=>div('notice',v)));
            const attach=await ui.modal.ask({title:info.name,body:content,no:'关闭',yes:'带到对话'});
            if(attach) ui.prefill('请帮我解释这份插件检查结果，先不要改动设置：\n'+JSON.stringify(info,null,2));
        } catch(e) {ui.toast(appError(e),true);}
    }
    async function toggle(item) {
        try {
            const result=await run('tt_toggle_plugin',{id:item.id,enabled:!item.enabled});
            if(result.changed) updated.textContent='已更新插件开关。请在生成结束并处理完草稿后重开 TT 生效。';
        } catch(e) {ui.toast(appError(e),true);}
        try {data=await run('tt_plugins');render();} catch(e){ui.toast(appError(e),true);}
    }
    function render() {
        const q=filter.value.trim().toLowerCase();
        const list=data.plugins.filter(p=>(p.name+' '+p.id).toLowerCase().includes(q) &&
            [true,p.enabled,!p.enabled,p.issues.length>0][scope.selectedIndex]);
        count.textContent=data.enabled+' / '+data.total+' 已启用';
        items.replaceChildren(...list.map(p=>{
            const item=btn(p.name,()=>details(p.id),{cls:'plugin-info'});
            item.replaceChildren(row(el('strong','',p.name),p.version?text('v'+p.version,'muted'):null),
                text(p.id,'mono muted'),...p.issues.map(v=>text(v,'warning')));
            const state=flag(p.enabled?'已启用':'已停用',p.enabled?'green':'');
            const toggleBtn=p.canToggle?btn(p.enabled?'停用':'启用',()=>toggle(p),{title:(p.enabled?'停用 ':'启用 ')+p.name,cls:'small'}):null;
            return div('plugin-row',item,row(state,toggleBtn));
        }));
        if(!list.length) items.append(empty(data.total?'没有匹配的插件':'未发现第三方插件'));
    }
    render();
    return div('stack',heading('插件管理','点击插件名查看依赖、版本与运行标记。',count),row(filter,scope),updated,items);
}

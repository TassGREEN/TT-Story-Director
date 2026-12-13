import {createAssistant} from './assistant.js';
import {pluginView} from './plugins.js';
import {reportsView} from './reports.js';
import {settingsView} from './settings.js';
import {createModals} from './modals.js';
import {createDirectorDock} from './director-dock.js';
import {VERSION} from './catalog.js';
import {btn,compactBtn,div,el,icon,row,text,empty,appError} from './elements.js';

export async function mount(services) {
    const host=el('div');
    host.id='tt-workbench';
    const root=host.attachShadow({mode:'open'});
    const css=el('link');
    css.rel='stylesheet';
    css.href=new URL('./workbench.css',import.meta.url).href;
    const styled=new Promise((resolve,reject)=>{
        css.onload=resolve;
        css.onerror=()=>reject(Error('工作台样式未能加载。'));
    });
    root.append(css);
    document.body.append(host);
    try {await styled;} catch (e) {host.remove();throw e;}
    const modal=createModals(root);
    const notice=div('toast');
    notice.hidden=true;
    notice.setAttribute('role','status');
    const mini=btn('助手正在运行',()=>open(),{cls:'mini',symbol:'feather'});
    mini.hidden=true;
    let page='chat',report='tt_status',generation=0,toastTimer,view=null,assistant;
    const pane=div('pane');
    const rail=el('aside','rail');
    const shade=div('shade');
    const toggleSidebar=compactBtn('menu','对话列表',()=>frame.classList.toggle('rail-open'),'mobile');
    const reload=compactBtn('refresh','刷新当前页',()=>void refresh());
    const dock=compactBtn('dock','切换停靠模式',()=>{
        frame.classList.toggle('docked');
        try{localStorage.setItem('ttWorkbench:dock',String(frame.classList.contains('docked')));}catch{}
        assistant.resize();
    },'dock');
    const close=compactBtn('close','收起工作台',hide);
    const nav=el('nav');
    const bridgeDot=div('status-dot');
    const directorDot=div('status-dot director-dot');
    const buttons=new Map();
    for (const [name,label,symbol] of [['chat','助手','chat'],['director','故事导演','director'],['plugins','插件','grid'],['diagnostics','诊断','pulse'],['settings','设置','tools']]) {
        const b=btn(label,()=>go(name),{symbol});
        if (name==='settings') b.append(bridgeDot);
        if (name==='director') b.replaceChildren(icon(symbol),el('span','',text('故事','director-prefix'),'导演'),directorDot);
        nav.append(b);
        buttons.set(name,b);
    }
    const frame=div('frame',rail,div('body',div('bar',toggleSidebar,nav,row(reload,dock,close)),pane),shade,notice);
    frame.hidden=true;
    frame.setAttribute('role','region');
    frame.setAttribute('aria-label','砚台工作台');
    try{frame.classList.toggle('docked',localStorage.getItem('ttWorkbench:dock')==='true');}catch{}
    shade.onclick=()=>frame.classList.remove('rail-open');
    frame.onkeydown=e=>{
        if(e.target.closest?.('#rm_api_block')) return; // Native controls own their shortcuts.
        e.stopPropagation();
        if(e.key==='Escape'){
            e.preventDefault();
            if(frame.classList.contains('rail-open')) frame.classList.remove('rail-open');
            else hide();
        }
    };
    frame.onkeyup=e=>{if(!e.target.closest?.('#rm_api_block')) e.stopPropagation();};
    root.append(frame,mini);
    function toast(value,bad=false) {
        notice.hidden=false;
        notice.textContent=value;
        notice.classList.toggle('bad',bad);
        clearTimeout(toastTimer);
        toastTimer=setTimeout(()=>notice.hidden=true,bad?6300:2900);
    }
    async function copy(value) {
        try{await services.copy(value);toast('已复制');}
        catch {toast('未能写入剪贴板，请手动复制。',true);}
    }
    function onRun(state) {
        const count=state.activeRuns.length;
        mini.hidden=!frame.hidden || !count;
        mini.title=count+' 个原生助手任务进行中';
    }
    const ui={toast,copy,modal,go,onRun,hide,selectReport:name=>report=name,currentSession:()=>assistant.control.state.id,
        prefill:value=>assistant.prefill(value),saved:profile=>assistant.saved(profile)};
    assistant=createAssistant(services,ui);
    const director=createDirectorDock({host,services,hide,reopen:()=>open('director'),manage:()=>go('settings','api'),onBusy:busy=>{
        directorDot.classList.toggle('on',busy);
        buttons.get('director').title=busy?'故事导演正在运行 · 进入查看或暂停':'故事导演';
    }});
    const brand=div('brand',div('brand-icon',icon('feather')),el('strong','','砚台'),text('TT 工作台','muted'));
    rail.append(brand,assistant.sidebar,div('rail-foot',text('砚台 · v'+VERSION,'stamp')));
    for (const [key,b] of buttons) b.setAttribute('aria-pressed',String(page===key));
    async function go(next,focus) {
        const token=++generation;
        frame.classList.remove('rail-open');
        if(next==='settings' && page===next && view && focus!=='reload') {
            view.activate(focus);
            return;
        }
        view?.dispose?.();
        if (next!=='director') director.leave();
        page=next;
        for (const [key,b] of buttons) b.setAttribute('aria-pressed',String(page===key));
        view=null;
        if (next==='director') {
            if(frame.hidden) return;
            if(director.attached) {
                if(focus==='fix') director.showCorrection();
                return;
            }
            pane.replaceChildren(empty('正在打开故事导演…'));
            try {
                await director.show(pane);
                if(token===generation && focus==='fix' && !director.showCorrection())
                    toast('按楼校正面板需要内置版导演。可直接对已授权的砚台助手说要修哪一楼。',true);
            }
            catch(e) {
                if(token===generation) pane.replaceChildren(div('scroll-page',
                    empty('故事导演暂时不可用',appError(e)),div('actions',btn('重新打开',()=>go('director'),{symbol:'refresh'}))));
            }
            return;
        }
        if (next==='chat') {
            pane.replaceChildren(assistant.main);
            assistant.show();
            return;
        }
        const box=div('scroll-page');
        pane.replaceChildren(box);
        box.append(empty('正在读取…'));
        try {
            let node;
            if(next==='settings') node=await settingsView(services,ui);
            else if(next==='plugins') node=await pluginView(services,ui);
            else {
                view=reportsView(services,ui,report);
                node=view.node;
            }
            if(token!==generation || frame.hidden) {
                node?.dispose?.();
                return;
            }
            box.replaceChildren(node);
            if(next==='settings') {
                view=node;
                view.activate(focus);
            }
        } catch(e) {
            if(token===generation) {
                view?.dispose?.();
                box.replaceChildren(empty('页面未能载入',next==='settings'?'请检查原生 A 抽屉配置后刷新。':appError(e)));
            }
        }
    }
    async function refresh() {
        if(reload.disabled) return;
        reload.disabled=true;
        try {
            if(page==='chat') await assistant.refresh();
            else await go(page,page==='settings'?'reload':undefined);
        } finally {reload.disabled=false;}
    }
    function onBridge() {
        bridgeDot.classList.toggle('on',services.bridgeEnabled);
        bridgeDot.classList.toggle('elevated',['full','debug'].includes(services.bridgeMode));
        bridgeDot.title=services.bridgeState.message;
        if(page==='settings' && !frame.hidden) view?.onBridge?.();
    }
    onBridge();
    function hide() {
        generation++;
        view?.dispose?.();
        view=null;
        frame.hidden=true;
        director.leave();
        onRun(assistant.control.state);
    }
    async function open(next=page) {
        frame.hidden=false;
        mini.hidden=true;
        await go(next);
        if(page!=='director') await assistant.refresh();
    }
    return {open,hide,toast,approve:modal.approve,onBridge,
        get visible(){return !frame.hidden;},
        get pending(){return assistant.pending || Boolean(services.notesDraft || root.querySelector('dialog[open]') ||
            (page==='settings' && !frame.hidden && (view?.querySelector('.tool-actions .primary:enabled') ||
                document.activeElement?.closest?.('#rm_api_block'))));},
        onEvent:()=>view?.onEvent?.(),
        dispose(){generation++;view?.dispose?.();modal.close();clearTimeout(toastTimer);director.dispose();assistant.dispose();host.remove();}};
}

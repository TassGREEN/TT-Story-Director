// The external director (if loaded) and the packaged one use the same chat
// records. Only one owns that data in a document. Keep its real DOM, listeners,
// pending proposals and pause controls alive when switching workbench tabs.
const SLOT='tw-director';
const find=id=>globalThis.document?.getElementById?.(id);
const current=()=>find('yd-story-director');
const control=(node,name)=>node?.querySelector?.('[data-d="'+name+'"]');

export function directorStatus() {
    const root=current();
    const external=Boolean(root && !root.dataset?.twBundled);
    return {
        source:external?'standalone':'builtin',
        loaded:root?.dataset?.ready==='1',
        embedded:root?.slot===SLOT && root.parentElement?.id==='tt-workbench' && !root.hidden,
        busy:control(root,'footer')?.hidden===false,
    };
}

async function loadRuntime() {
    const [runtime,worldInfo]=await Promise.all([
        import('./director/runtime.js'),import('/scripts/world-info.js'),
    ]);
    return options=>runtime.createBuiltin(options,worldInfo);
}

function standalone(root) {
    const mini=find('yd-director-live');
    const show=control(mini,'show'),close=control(root,'close');
    if(root.dataset.ready!=='1' || root.parentElement!==document.body || root.slot ||
       !show?.onclick || !close?.onclick || !control(root,'footer') ||
       !['talk','run','setup'].every(name=>root.querySelector('[data-page="'+name+'"]')))
        throw Error('独立版故事导演还未就绪或不兼容。请稍后刷新，或停用独立版并重开 TT 使用内置版。');
    return {root,mini,open:()=>show.click(),hide:()=>close.click()};
}

export function createDirectorDock({host,services,reopen,hide,onBusy,manage,load=loadRuntime}) {
    let builtin,active,loading,observed,observer,disposed=false,sequence=0;
    function observe(root) {
        if(!root || root===observed) return;
        observer?.disconnect();
        observed=root;
        const footer=control(root,'footer');
        if(!footer) return;
        const sync=()=>{
            if(disposed || observed!==root) return;
            onBusy(!footer.hidden);
            // Escape is handled inside the director so it never submits a TT
            // message. A native hide must also collapse the surrounding frame.
            if(active?.panel.root===root && root.hidden) hide();
        };
        observer=new MutationObserver(sync);
        const options={attributes:true,attributeFilter:['hidden']};
        observer.observe(footer,options);
        observer.observe(root,options);
        sync();
    }
    observe(current());

    function leave() {
        sequence++;
        if(!active) return;
        const {panel,marker,sensitive}=active;
        active=null;
        const {root}=panel;
        if(!root.hidden) panel.hide();
        root.removeAttribute('slot');
        if(sensitive===null) root.removeAttribute('data-tt-sensitive');
        else root.setAttribute('data-tt-sensitive',sensitive);
        if(marker.isConnected) marker.replaceWith(root);
        else document.body.append(root);
    }

    async function show(pane) {
        if(disposed || active) return;
        const requested=++sequence;
        if(!current()) {
            // No static import outside the extension. Resolve once, but check
            // the page again after awaiting a potentially slow module load.
            let create;
            try {
                loading??=load();
                create=await loading;
            } catch {
                loading=null;
                throw Error('未能载入内置故事导演。请核对砚台安装包中的 director 目录。');
            }
            if(disposed || requested!==sequence) return;
            if(!current()) {
                if(find('yd-director-live') || builtin) throw Error('检测到未完成的导演实例，请重开 TT。');
                try {
                    builtin=create({tt:services.tt,context:services.context,busy:services.busy,
                        corrections:services.corrections,connections:services.connections,bridgeBusy:services.diagnostics.isWorking,reopen,manage});
                } catch {
                    throw Error('内置故事导演初始化失败。请核对酒馆版本和聊天事件后再试。');
                }
            }
        }
        const panel=builtin || standalone(current());
        const {root}=panel;
        if(current()!==root || !root.isConnected) throw Error('故事导演实例已变化，请重开 TT。');
        if(root.querySelector('dialog[open]')) throw Error('请先在故事导演中处理正在预览的方案。');
        observe(root);
        // Keep the panel in light DOM so its ID, labels, styles and host events
        // continue to work. Only its rendered position is inside the shadow UI.
        const slot=document.createElement('slot');
        slot.name=SLOT;
        const stage=document.createElement('div');
        stage.className='director-stage';
        stage.append(slot);
        pane.replaceChildren(stage);
        const marker=document.createComment('TT director home');
        root.before(marker);
        active={panel,marker,sensitive:root.getAttribute('data-tt-sensitive')};
        try {
            root.dataset.ttSensitive='true';
            root.slot=SLOT;
            host.append(root);
            panel.open();
            if(root.hidden) throw Error();
        } catch {
            leave();
            throw Error('故事导演未能打开，已还原原面板。请重开 TT 后再试。');
        }
    }
    return {
        show,leave,
        showCorrection(){
            if(!active?.panel.showCorrection) return false;
            active.panel.showCorrection();
            return true;
        },
        get attached(){return Boolean(active);},
        dispose() {
            disposed=true;
            observer?.disconnect();
            leave();
            builtin?.dispose();
        },
    };
}

import {btn, compactBtn, div, el, flag, hint, row, spread, text, codeBlock} from './elements.js';

export function createModals(root) {
    const dialog=el('dialog','prompt');
    dialog.dataset.ttSensitive='true';
    dialog.setAttribute('aria-labelledby','tw-dialog-title');
    root.append(dialog);
    let dismiss;
    function ask({title,body,yes='确认',no='取消',danger=false,signal,focus,valid}) {
        if (dialog.open || signal?.aborted) return Promise.resolve(false);
        return new Promise(resolve=>{
            function finish(value) {
                if (dismiss!==abort) return;
                dismiss=null;
                signal?.removeEventListener('abort',abort);
                dialog.close();
                dialog.replaceChildren();
                resolve(value);
            }
            function abort(){finish(false);}
            dismiss=abort;
            const cancel=btn(no,abort);
            const confirm=btn(yes,event=>{
                if (!event.isTrusted) return;
                if (!signal?.aborted && (!valid || valid())) finish(true);
            },{cls:danger?'danger':'primary'});
            const label=el('h3','',title);
            label.id='tw-dialog-title';
            dialog.replaceChildren(spread(label,compactBtn('close','关闭',abort)),div('dialog-body',body),div('actions',cancel,yes?confirm:null));
            dialog.oncancel=e=>{e.preventDefault();abort();};
            dialog.onkeydown=e=>{e.stopPropagation();};
            signal?.addEventListener('abort',abort,{once:true});
            try {dialog.showModal();(focus || cancel).focus();} catch {abort();}
        });
    }
    function approve({title,detail,preview,confirmLabel,signal,source,runId,write}) {
        const fromAgent=source==='agent';
        const external=source==='codex';
        return ask({title,yes:confirmLabel||'允许这次操作',no:'拒绝',danger:true,signal,
            body:div('stack',
                row(flag(external?'来自本机 Codex':fromAgent?'来自应用内助手':'来自工作台','gold'),
                    fromAgent && runId?text('任务 '+runId.slice(0,8),'muted'):null,
                    external?text('40 秒未确认将自动拒绝','muted'):null),
                el('p','detail',detail),preview?codeBlock(preview):null,
                hint(write?'仅允许这一次。取消任务或关闭桥不会撤销已提交的操作。':'仅本次有效。不确定时请拒绝。'))});
    }
    async function rename(old) {
        const input=el('input');
        input.value=old||'';
        input.maxLength=120;
        input.placeholder='输入标题';
        input.setAttribute('aria-label','对话标题');
        const yes=await ask({title:'重命名对话',body:input,yes:'保存',focus:input,valid:()=>{
            input.setCustomValidity(input.value.trim()?'':'请输入标题');
            return input.reportValidity();
        }});
        return yes?input.value.trim():null;
    }
    async function branch(current,preview,editing) {
        const draft=el('textarea','branch-text');
        draft.rows=6;
        draft.value=current;
        draft.setAttribute('aria-label','分支中的问题');
        const details=el('details','preview');
        const info=hint(''),send=codeBlock('');
        details.append(el('summary','','查看实际发送内容'),send);
        function update() {
            if(!draft.value.trim()){
                info.textContent='请先填入问题。';send.textContent='';return;
            }
            try {
                const result=preview(draft.value.trim());
                info.textContent='携带前文 '+result.pairs+' 组问答'+(result.truncated?'，已省略更早内容':'')+'。不带入旧回答和工具记录。';
                send.textContent=result.text;
            } catch(e){info.textContent=e.message;send.textContent='';}
        }
        draft.oninput=update;
        update();
        const ok=await ask({title:editing?'编辑并重发':'从这里重发',yes:'新建分支并发送',body:div('stack',
            hint('原对话完整保留。之前的工具操作不会撤销，助手可能再次调用工具。'),draft,info,details),
            focus:editing?draft:null,valid:()=>Boolean(send.textContent && draft.value.trim())});
        return ok?{text:draft.value.trim(),preview:send.textContent}:null;
    }
    return {ask,rename,approve,branch,close:()=>dismiss?.()};
}

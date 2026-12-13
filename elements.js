const paths={
    director:'M3 10h18v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 10 2 6l18-4 1 4zM6 5l4 3m2-4 4 3M3 14h18M7 10l3 4m3-4 3 4',
    feather:'M3 21 17 7M6 18h7l3-3h-5m-5 3v-7l7-7a5 5 0 0 1 7 7l-2 2h-4',
    chat:'M20 14a4 4 0 0 1-4 4H9l-5 3v-3a3 3 0 0 1-2-3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4zM7 9h8M7 13h4',
    plus:'M12 5v14M5 12h14',close:'M6 6l12 12M18 6 6 18',
    down:'m6 9 6 6 6-6',back:'m14 6-6 6 6 6',menu:'M3 6h18M3 12h18M3 18h18',
    send:'M12 20V4m-7 7 7-7 7 7',stop:'M6 6h12v12H6z',
    fork:'M6 4v14c0-6 12-3 12-11M4 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 7l3-4 3 4',
    copy:'M9 9h11v12H9zM15 6V3H4v12h2',
    edit:'m4 16-1 5 5-1L21 7l-4-4zM14 6l4 4',
    dock:'M3 4h18v16H3zM14 4v16',
    refresh:'M20 5v6h-6M4 19v-6h6M5 8a8 8 0 0 1 15 3M4 13a8 8 0 0 0 15 3',
    tools:'M4 6h8m4 0h4M4 12h3m4 0h9M4 18h9m4 0h3M12 4v4m-5 2v4m10 2v4',
    grid:'M3 3h7v7H3zm11 0h7v7h-7zm0 11h7v7h-7zM3 14h7v7H3z',
    pulse:'M2 12h5l3-8 4 16 3-8h5',
    link:'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 4a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
    check:'m4 12 5 5L20 6',more:'M5 12h.1M12 12h.1M19 12h.1',
    archive:'M3 4h18v4H3zM5 8v12h14V8M9 12h6',
    book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6l3 1',
};
export function icon(name) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',paths[name]??paths.chat);
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    svg.append(path);
    return svg;
}
export function el(tag,cls,...children) {
    const node=document.createElement(tag);
    if (cls) node.className=cls;
    node.append(...children.filter(c=>c!==null && c!==undefined && c!==false));
    return node;
}
export const div=(cls,...contents)=>el('div',cls,...contents);
export const text=(value,cls='')=>el('span',cls,String(value??''));
export const flag=(label,type='')=>text(label,'flag '+type);
export function btn(label,handler,{symbol,cls='',only=false,title=label}={}) {
    const node=el('button',cls+(only?' square':''),symbol?icon(symbol):null,only?null:label);
    node.type='button';
    node.title=title;
    node.setAttribute('aria-label',label);
    if (handler) node.onclick=handler;
    return node;
}
export const compactBtn=(symbol,label,handler,cls='')=>btn(label,handler,{symbol,cls,only:true});
export function search(placeholder,update) {
    const node=el('input','search');
    node.placeholder=placeholder;
    node.type='search';
    node.setAttribute('aria-label',placeholder);
    node.oninput=()=>update(node.value.trim().toLowerCase());
    return node;
}
export const time=(stamp,day=false)=>{
    const date=new Date(stamp);
    if (!stamp || !Number.isFinite(date.getTime())) return '';
    const pad=n=>String(n).padStart(2,'0');
    return day?(date.getMonth()+1)+'/'+date.getDate():[date.getHours(),date.getMinutes(),date.getSeconds()].map(pad).join(':');
};
export const row=(...items)=>div('row',...items);
export const spread=(...items)=>div('spread',...items);
export function heading(title,sub,...actions) {
    return spread(div('section-title',el('h2','',title),el('p','hint',sub)),row(...actions));
}
export function empty(title,sub='') {
    return div('empty',el('strong','',title),sub?el('p','hint',sub):null);
}
export const hint=value=>el('p','hint',value);
export const codeBlock=value=>el('pre','raw',String(value));
export const appError=e=>e?.name==='AbortError'?'操作已取消。':String(e?.message||'操作未完成，请稍后重试。').slice(0,240);

// One real Markdown file in TT's private extension store, never in the Git
// checkout. The editable preamble is user-owned. Each generated section has
// a cursor, not a copy of the conversation or a model/connection identifier.
const location={namespace:'tt-workbench',table:'assistant'};
const file={...location,key:'memory.md'};
const options={...location,key:'options'};
const tag='<!-- tt-workbench:session ';
const MAX_BYTES=1024*1024;
export const NOTE_LIMIT=2400, SUMMARY_LIMIT=600;
export const validId=id=>typeof id==='string' && /^[a-z0-9_-]{1,160}$/i.test(id);
const invalid=()=>{throw Error('共享笔记格式异常或过大，请检查 memory.md。');};
export function checkNotes(notes) {
    if(typeof notes!=='string' || notes.length>NOTE_LIMIT || notes.includes('<!-- tt-workbench:')) invalid();
    return notes.trim();
}

function parse(raw) {
    const [head,...sections]=raw.replace(/\r\n?/g,'\n').split(tag);
    const notes=checkNotes(head),entries=new Map();
    for(const part of sections) {
        const end=part.indexOf(' -->\n');
        if(end<0) invalid();
        const {id,createdAt,seq,runId,at,cleared}=JSON.parse(part.slice(0,end));
        const summary=part.slice(end+5).trim();
        if(!validId(id) || !validId(runId) || entries.has(id) || typeof createdAt!=='string' ||
            !Number.isFinite(Date.parse(createdAt)) || !Number.isSafeInteger(seq) || seq<1 ||
            !Number.isSafeInteger(at) || at<=0 || (!summary && !cleared) || summary.length>SUMMARY_LIMIT ||
            summary.includes('<!-- tt-workbench:')) invalid();
        entries.set(id,{id,createdAt,seq,runId,at,summary});
    }
    return {raw,notes,entries};
}

export async function readBook(store) {
    const keys=await store.listBlobKeys(location);
    if(!Array.isArray(keys)) invalid();
    if(!keys.includes(file.key)) return parse('');
    const blob=await store.getBlob(file);
    if(blob.size>MAX_BYTES) invalid();
    return parse(new TextDecoder('utf-8',{fatal:true}).decode(await blob.arrayBuffer()));
}

export async function writeBook(store,book) {
    const {notes,entries}=book;
    const sections=[checkNotes(notes),...Array.from(entries.values(),({summary,...cursor})=>
        tag+JSON.stringify(summary?cursor:{...cursor,cleared:true})+' -->\n'+summary.trim())];
    const raw=sections.filter(Boolean).join('\n\n')+'\n';
    parse(raw);
    const data=new TextEncoder().encode(raw);
    // Do not silently overwrite a note edited outside the workbench.
    if(data.length>MAX_BYTES || (await readBook(store)).raw!==book.raw) invalid();
    await store.setBlob({...file,data});
    if((await readBook(store)).raw!==raw) invalid();
}

export async function readSince(store) {
    const result=await store.tryGetJson(options);
    if(result.found===false) return 0;
    const value=result.value?.autoSince;
    if(!Number.isSafeInteger(value) || value<0) invalid();
    return value;
}
export async function writeSince(store,autoSince) {
    await store.setJson({...options,value:{autoSince}});
    if(await readSince(store)!==autoSince) invalid();
}

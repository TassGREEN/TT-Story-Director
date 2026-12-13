// Keys stay in this WebView's IndexedDB. The wrapping key is a non-exportable
// CryptoKey; the normalized service URL is authenticated as part of the ciphertext.
const dbName = 'tt-story-director-vault';
const enc = new TextEncoder();

async function entry(mode, operation) {
    if (!globalThis.indexedDB || !globalThis.crypto?.subtle) throw Error('本机加密存储不可用，未保存密钥。');
    const db = await new Promise((resolve,reject)=>{
        const open=indexedDB.open(dbName,1);
        open.onupgradeneeded=()=>open.result.createObjectStore('credentials');
        open.onsuccess=()=>resolve(open.result);
        open.onerror=()=>reject(Error('无法打开导演密钥存储。'));
    });
    try {
        return await new Promise((resolve,reject)=>{
            const tx=db.transaction('credentials',mode);
            const request=operation(tx.objectStore('credentials'));
            tx.oncomplete=()=>resolve(request.result);
            tx.onabort=()=>reject(Error('导演密钥存储操作未完成。'));
        });
    } finally { db.close(); }
}

export async function putKey(endpoint,secret) {
    if (!endpoint || !secret || /[\r\n]/.test(secret)) throw Error('请检查密钥和服务地址。');
    try {
        const wrap=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(endpoint)},wrap,enc.encode(secret));
        await entry('readwrite',store=>store.put({wrap,iv,data},endpoint));
    } catch { throw Error('本机加密存储失败，密钥未保存。请检查 TT 的本地存储。'); }
}

export async function getKey(endpoint) {
    try {
        const record=await entry('readonly',store=>store.get(endpoint));
        if (!record) throw Error();
        const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv,additionalData:enc.encode(endpoint)},record.wrap,record.data);
        return new TextDecoder().decode(decoded);
    } catch { throw Error('无法读取此地址已保存的密钥，请重新填写并保存。'); }
}

export function forgetKey(endpoint) {
    return entry('readwrite',store=>store.delete(endpoint));
}

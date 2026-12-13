import { CATALOG, toolId } from './catalog.js';

const ownIds=new Set(CATALOG.map(tool=>toolId(tool.name)));
const writing=new WeakSet();
// Tool and model changes both replace the same complete Session profile.
export async function editProfile(api,edit) {
    const sessions=api.agent.sessions;
    if(writing.has(sessions)) throw Error('助手设置正在保存，请稍后再试。');
    writing.add(sessions);
    try {return await edit(sessions);}
    finally {writing.delete(sessions);}
}
export const savingProfile=api=>writing.has(api?.agent?.sessions);

export function allowed(profile) {
    return (profile?.tools?.allow??[]).filter(id=>ownIds.has(id) && !profile.tools.deny?.includes(id));
}

// The assistant has a single shared profile: edit only our ids, never overwrite other tools or connection settings.
export function updateProfile(profile,chosen,registered) {
    if (!Array.isArray(profile?.tools?.allow)) throw Error('请先在 A 抽屉保存一次助手模型。');
    const ids=new Set(chosen);
    for(const id of ids) if (!ownIds.has(id) || !registered.some(item=>item.ok && item.id===id))
        throw Error('选择的工具尚未注册，请重开 TT 后再试。');
    return {...profile,tools:{...profile.tools,
        allow:[...profile.tools.allow.filter(id=>!ownIds.has(id)),...ids],
        deny:(profile.tools.deny||[]).filter(id=>!ids.has(id)),
    }};
}
export async function saveTools(api,baseline,chosen,registered) {
    return editProfile(api,sessions=>saveSelection(sessions,baseline,chosen,registered));
}
async function saveSelection(sessions,baseline,chosen,registered) {
    const {profile}=await sessions.profile.load();
    if (JSON.stringify(allowed(profile))!==JSON.stringify(baseline)) throw Error('助手工具选择已发生变化，请重新打开设置。');
    const next=updateProfile(profile,chosen,registered);
    await sessions.profile.save(next);
    const saved=(await sessions.profile.load()).profile;
    const sameSet=(a,b)=>Array.isArray(a) && a.length===b.length && b.every(item=>a.includes(item));
    if (!saved || saved.id!==next.id || !sameSet(saved.tools?.allow,next.tools.allow) ||
        !sameSet(saved.tools.deny??[],next.tools.deny) || saved.model?.mode!==next.model?.mode ||
        saved.model?.connectionRef!==next.model?.connectionRef || saved.model?.modelId!==next.model?.modelId ||
        saved.preset?.ref?.name!==next.preset?.ref?.name ||
        saved.instructions?.agentSystemPrompt!==next.instructions?.agentSystemPrompt)
        throw Error('没有确认设置已生效，请刷新助手配置。');
    return saved;
}

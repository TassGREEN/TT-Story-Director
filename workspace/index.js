import { BridgeFault } from '../bridge/contract.js';
import { directorStatus } from '../director-dock.js';
import { sharePage } from './common.js';
import { characterCounts, characters, openCharacter, presets, selectPreset, setWorldbook, worldbookCounts, worldbooks, canSetWorldbook } from './library.js';
import { canSetTheme, displayState, setDisplay, themes } from './display.js';

function optional(read) {
    try {return read();} catch {return null;}
}

// Availability is per feature. An absent preset manager must not disable
// the bookshelf. Never include a card, title, prompt or raw host error here.
async function overview({context,host,loadWorld,loadPower,getTools,connections,restartReady,memoryCapabilities,storyAccess}) {
    const [world,power,registration,summary,ready,access,story]=await Promise.all([
        loadWorld().catch(()=>null),loadPower().catch(()=>null),getTools?.(),
        connections?.summary().catch(()=>null),restartReady?.().catch(()=>null),
        memoryCapabilities?.().catch(()=>null),
        storyAccess?.().catch(()=>null),
    ]);
    const ctx=context();
    const cards=optional(()=>characterCounts(ctx));
    const books=optional(()=>worldbookCounts(world));
    const themeCount=optional(()=>themes(ctx).length);
    const manager=optional(()=>ctx.getPresetManager());
    const save=typeof host?.saveSettings==='function';
    const shared=directorStatus().source==='builtin';
    return {
        connection:summary?{...summary,shared,directorReady:shared && summary.directorReady}:null,
        ...(restartReady?{restartReady:ready}:{}),
        ...(memoryCapabilities?{assistantAccess:access}:{}),
        ...(storyAccess?{correctionAccess:story?.correctionAccess??null,inspectionAccess:story?.inspectionAccess??null}:{}),
        counts:{characters:cards?.characters??null,favorites:cards?.favorites??null,
            presets:optional(()=>presets(ctx).length),worldbooks:books?.worldbooks??null,
            globalWorldbooks:books?.globalWorldbooks??null,themes:themeCount},
        ...displayState(ctx),
        capabilities:{
            openCharacter:typeof ctx.selectCharacterById==='function',
            selectPreset:save && typeof manager?.findPreset==='function' && typeof manager.selectPreset==='function' &&
                typeof manager.getSelectedPreset==='function' && !manager.select?.[0]?.disabled,
            setWorldbook:save && canSetWorldbook(world),
            setTheme:save && Boolean(themeCount) && canSetTheme(ctx,power),
        },
        session:registration?{registered:registration.filter(t=>t.ok).length,failed:registration.filter(t=>!t.ok).map(t=>t.name)}:null,
    };
}

export async function runWorkspace(controls,tool,args) {
    const list=read=>sharePage(controls,tool.title,args,read);
    switch(tool.name) {
        case 'tt_workspace': return overview(controls);
        case 'tt_characters': return list(characters);
        case 'tt_open_character': return openCharacter(controls,args);
        case 'tt_presets': return list(presets);
        case 'tt_select_preset': return selectPreset(controls,args);
        case 'tt_worldbooks': {
            const world=await controls.loadWorld();
            return list(ctx=>worldbooks(ctx,world));
        }
        case 'tt_set_worldbook': return setWorldbook(controls,await controls.loadWorld(),args);
        case 'tt_themes': return list(themes);
        case 'tt_set_display': return setDisplay(controls,args);
        default:throw new BridgeFault('invalid');
    }
}

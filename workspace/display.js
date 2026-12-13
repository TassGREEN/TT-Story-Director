import { isLabel } from './tools.js';
import { commit, pinContext, requireState, same, unique } from './common.js';

const layouts=['flat','bubbles','document'];
const styles={
    layout:{label:'聊天样式',key:'chat_display',id:'chat_display',type:'select-one',event:'change'},
    fontPercent:{label:'字号缩放',key:'font_scale',id:'font_scale',type:'range',min:50,max:150,scale:100},
    widthPercent:{label:'聊天宽度',key:'chat_width',id:'chat_width_slider',type:'range',min:25,max:100,scale:1},
    reducedMotion:{label:'减少动画',key:'reduced_motion',id:'reduced_motion',type:'checkbox',event:'input'},
    noBlur:{label:'背景模糊',key:'fast_ui_mode',id:'fast_ui_mode',type:'checkbox',event:'change'},
    noShadows:{label:'文字阴影',key:'noShadows',id:'noShadowsmode',type:'checkbox',event:'change'},
};
const element=id=>globalThis.document?.getElementById(id);
const toNative=(spec,value)=>spec.scale?value/spec.scale:spec.type==='select-one'?layouts.indexOf(value):value;
const jQuery=()=>globalThis.jQuery || globalThis.$;

function control(ctx,field) {
    const spec=styles[field],node=element(spec.id);
    const raw=ctx.powerUserSettings?.[spec.key];
    let value=null;
    if(spec.scale && typeof raw==='number') {
        const n=Math.round(raw*spec.scale);
        if(n>=spec.min && n<=spec.max && Math.abs(raw*spec.scale-n)<1e-6) value=n;
    } else if(spec.type==='select-one' && Number.isInteger(raw)) value=layouts[raw]??null;
    else if(spec.type==='checkbox' && typeof raw==='boolean') value=raw;
    const adjustable=Boolean(value!==null && node?.type===spec.type && !node.disabled &&
        (spec.type!=='select-one' || node.value!=='') &&
        (spec.type==='checkbox'?node.checked===raw:Number(node.value)===toNative(spec,value)) &&
        (!spec.scale || typeof jQuery()==='function'));
    return {node,value,adjustable};
}

export function displayState(ctx) {
    const display={},adjustable=[];
    for(const field of Object.keys(styles)) {
        const state=control(ctx,field);
        display[field]=state.value;
        if(state.adjustable) adjustable.push(field);
    }
    return {display,adjustable};
}

function format(field,value) {
    if(field==='layout') return ['平铺','气泡','文档'][layouts.indexOf(value)];
    if(styles[field].scale) return value+'%';
    const on=field==='reducedMotion'?value:!value;
    return on?'开':'关';
}

function accepts({spec,node,native}) {
    if(spec.scale) {
        const min=Number(node.min),max=Number(node.max),step=Number(node.step);
        if(!(native>=min && native<=max)) return false;
        if(step>0) {
            const steps=(native-min)/step;
            return Math.abs(steps-Math.round(steps))<1e-6;
        }
    }
    if(spec.type==='select-one')
        return Array.from(node.options).some(option=>!option.disabled && option.value===String(native));
    return true;
}

function changeStyles({context,host,review},args) {
    const current=pinContext(context);
    const initial=context(),settings=initial.powerUserSettings;
    const before=displayState(initial).display;
    const plan=Object.keys(args).map(field=>{
        const {node,value,adjustable}=control(initial,field);
        const spec=styles[field];
        const item={spec,field,node,value,native:toNative(spec,args[field])};
        requireState(adjustable && accepts(item),'locked');
        return item;
    });
    const prior=Object.fromEntries(plan.map(p=>[p.field,p.value]));
    const diff=plan.filter(p=>p.value!==args[p.field]);
    return review({
        title:'调整酒馆显示设置？',confirmLabel:'应用这些设置',
        detail:plan.map(({spec,field,value})=>spec.label+'：'+format(field,value)+' → '+format(field,args[field])).join('\n')+
            '\n使用 TT 原生控件并保存。切换主题后部分设置可能被覆盖。不会改变聊天上下文或删除楼层。',
    },async()=>{
        current();
        const ctx=context();
        requireState(ctx.powerUserSettings===settings && same(displayState(ctx).display,before),'stale');
        for(const item of plan) {
            const now=control(ctx,item.field);
            requireState(now.node===item.node && now.adjustable && accepts(item),'stale');
        }
        if(diff.length) await commit(()=>{
            for(const {spec,node,native,field,value} of diff) {
                const now=control(context(),field);
                requireState(now.node===node && now.adjustable && now.value===value,'unknown');
                if(spec.scale) {
                    // TT defers slider presentation until mouseup unless forced.
                    jQuery()(node).val(native).trigger('input',{forced:true});
                } else {
                    if(spec.type==='checkbox') node.checked=native;
                    else node.value=String(native);
                    node.dispatchEvent(new Event(spec.event,{bubbles:true}));
                }
            }
        },()=>{
            const latest=context();
            return latest.powerUserSettings===settings && plan.every(({node,field})=>{
                const now=control(latest,field);
                return now.node===node && now.adjustable && now.value===args[field];
            });
        },host);
        return {changed:diff.length>0,previous:prior,values:args};
    });
}

export function themes(ctx) {
    const node=element('themes');
    requireState(node?.options && ctx.powerUserSettings);
    return Array.from(node.options).filter(o=>isLabel(o.value) && !o.disabled).map(o=>({
        name:o.value,current:ctx.powerUserSettings.theme===o.value,fallback:ctx.powerUserSettings.theme_fallback===o.value,
    }));
}

export function canSetTheme(ctx,power) {
    const picker=element('themes');
    const user=ctx.powerUserSettings;
    return typeof power?.applyGlobalTheme==='function' && picker?.disabled===false &&
        isLabel(user?.theme_fallback) && isLabel(user?.theme) && picker.value===user.theme;
}

function changeTheme({context,host,review},power,theme) {
    const current=pinContext(context);
    const before=context().powerUserSettings;
    const fallback=before?.theme_fallback,active=before?.theme;
    const picker=element('themes');
    requireState(canSetTheme(context(),power),'locked');
    unique(themes(context()).map(t=>t.name),theme);
    return review({
        title:'更改全局默认主题？',confirmLabel:'设置默认主题',
        detail:JSON.stringify(fallback)+' → '+JSON.stringify(theme)+
            '\n应用本地已安装的主题及其自带样式，可能覆盖排版、动效或触发其他插件。聊天和角色的专属主题仍优先。',
    },async()=>{
        current();
        requireState(context().powerUserSettings===before && before.theme_fallback===fallback && before.theme===active &&
            element('themes')===picker && canSetTheme(context(),power),'stale');
        unique(themes(context()).map(t=>t.name),theme);
        const changed=fallback!==theme;
        if(changed) await commit(()=>power.applyGlobalTheme(theme),()=>{
            const settings=context().powerUserSettings;
            return settings===before && settings.theme_fallback===theme && isLabel(settings.theme) && picker.value===settings.theme;
        },host);
        // A bound theme can legitimately win. Never unbind it or report a visual change in that case.
        return {theme,changed,effective:before.theme===theme};
    });
}

export async function setDisplay(controls,args) {
    requireState(typeof controls.host?.saveSettings==='function');
    if(args.theme!==undefined) return changeTheme(controls,await controls.loadPower(),args.theme);
    return changeStyles(controls,args);
}

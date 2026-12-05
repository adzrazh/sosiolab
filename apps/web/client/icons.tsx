import {brandIcons,uiIcons,type IconName,type BrandIconName} from './icon-pack.js';
export type {IconName,BrandIconName} from './icon-pack.js';
export function Icon({name,size=20,className}:{name:IconName;size?:number;className?:string}){
 const Shape=uiIcons[name];return <Shape width={size} height={size} strokeWidth={1.75} className={['app-icon',className].filter(Boolean).join(' ')} aria-hidden="true" focusable="false" data-icon={name}/>;
}
export function BrandIcon({name,size=20,className}:{name:BrandIconName;size?:number;className?:string}){
 const shape=brandIcons[name];return <svg width={size} height={size} viewBox="0 0 24 24" className={['app-icon','brand-icon',className].filter(Boolean).join(' ')} fill="currentColor" stroke="none" aria-hidden="true" focusable="false" data-brand-icon={name} style={name==='facebook'?{color:'#0866ff'}:undefined}>{name==='facebook'&&<circle cx="12" cy="12" r="12" fill="#fff"/>}<path d={shape.path}/></svg>;
}

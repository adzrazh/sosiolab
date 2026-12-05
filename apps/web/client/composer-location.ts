import {Temporal} from '@js-temporal/polyfill';
import type {Provider} from '../../../packages/domain/editorial-types.js';
import {channelPath} from './channel-paths.js';

export function validCalendarDate(value:string|null):string|undefined{
 try{if(value&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Temporal.PlainDate.from(value).toString()===value)return value;}catch{/* Ignore invalid navigation metadata. */}
}
export function composerLocation(brandId:string,zone:string,search=window.location.search){
 const q=new URLSearchParams(search),same=q.get('brand')===brandId;
 const today=Temporal.Now.plainDateISO(zone).toString();
 const date=same?validCalendarDate(q.get('return_date'))??today:today;
 const view=same&&['month','week','day','list'].includes(q.get('return_view')??'')?q.get('return_view')!:'month';
 let time='';try{const raw=q.get('at');if(same&&raw&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)){Temporal.PlainDateTime.from(raw);time=raw;}}catch{/* User still chooses time in the composer. */}
 return {date,view,time};
}
export function calendarReturnUrl(provider:Provider,brandId:string,date:string,view:string,contentId?:string,saved?:string){
 return channelPath(provider,view==='list'?'list':'')+'?'+new URLSearchParams({brand:brandId,date,view,...contentId?{focus:contentId}:{},...saved?{saved}:{}});
}

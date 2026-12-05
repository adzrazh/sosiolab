import {useEffect,useId,useRef,useState} from 'react';
import type {CSSProperties,KeyboardEvent} from 'react';
import type {Brand} from './types.js';
import {Icon} from './ui.js';

function Avatar({brand}:{brand?:Brand}){
 return <span className="brand-picker-avatar" aria-hidden="true" style={{'--brand-color':brand?.color??'#7c6be8'} as CSSProperties}>{brand?.name.replace(/^Brand\s+/i,'').slice(0,2).toUpperCase()??<Icon name="plus" size={18}/>}</span>;
}
export function BrandPicker({brands,selectedId,disabled,onSelect,onAdd,contextKey}:{brands:Brand[];selectedId:string;disabled:boolean;onSelect:(id:string)=>void;onAdd:()=>void;contextKey:string}){
 const [open,setOpen]=useState(false),[focused,setFocused]=useState(0),root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),add=useRef<HTMLButtonElement>(null),id=useId();
 const selected=brands.find(b=>b.id===selectedId);
 function close(restore=false){setOpen(false);if(restore)trigger.current?.focus();}
 function focusOption(index:number){const options=root.current?.querySelectorAll<HTMLButtonElement>('[role=option]');if(!options?.length){add.current?.focus();return;}const next=(index+options.length)%options.length;setFocused(next);options[next].focus();}
 useEffect(()=>{setOpen(false);},[contextKey]);
 useEffect(()=>{
  if(!open)return;
  focusOption(Math.max(0,brands.findIndex(b=>b.id===selectedId)));
  const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))close();};
  document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);
 },[open]);
 function keys(event:KeyboardEvent){
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);}
  else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
   event.preventDefault();const current=Array.from(root.current?.querySelectorAll('[role=option]')??[]).indexOf(document.activeElement!);
   focusOption(event.key==='Home'?0:event.key==='End'?brands.length-1:event.key==='ArrowUp'?(current<0?brands.length-1:current-1):current+1);
  }
 }
 return <div ref={root} className="brand-picker" onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))close();}}>
  <button ref={trigger} type="button" className="brand-picker-trigger" aria-label="Brand aktif" aria-describedby={`${id}-current`} aria-expanded={open} aria-haspopup="dialog" aria-controls={open?id:undefined} data-brand-id={selectedId} disabled={disabled} title={selected?.name} onClick={()=>setOpen(v=>!v)} onKeyDown={event=>{if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();setOpen(true);}else if(event.key==='Escape')close(true);}}><Avatar brand={selected}/><span id={`${id}-current`} className="brand-picker-current">{selected?.name??'Pilih brand'}</span><Icon name="chevron" size={14}/></button>
  {open&&<div id={id} role="dialog" aria-label="Pilih brand" className="brand-picker-popover" onKeyDown={keys}>
   <button ref={add} type="button" className="brand-picker-add" onClick={()=>{close(true);onAdd();}}><span className="brand-picker-plus"><Icon name="plus" size={17}/></span>Tambah brand</button>
   <div role="listbox" aria-label="Brand terdaftar" className="brand-picker-options">{brands.map((brand,index)=><button key={brand.id} type="button" role="option" aria-label={brand.name} aria-selected={brand.id===selectedId} tabIndex={index===focused?0:-1} data-brand-id={brand.id} className="brand-picker-option" onFocus={()=>setFocused(index)} onClick={()=>{close(true);onSelect(brand.id);}}><Avatar brand={brand}/><span>{brand.name}</span>{brand.id===selectedId&&<Icon name="check" size={15}/>}</button>)}</div>
   {!brands.length&&<p className="brand-picker-empty">Belum ada brand terdaftar.</p>}
  </div>}
 </div>;
}

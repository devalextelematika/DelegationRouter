import type {Ref,ButtonHTMLAttributes,InputHTMLAttributes,TextareaHTMLAttributes,ReactNode} from 'react';

// Plugin-owned copies of the installed BB 0.6.79 control recipes.
// Reference: native button, switch and textarea assets; no private host imports.
const focus='focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';
const control='w-full rounded-md border border-input bg-transparent text-sm text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50';
export function Button({variant='outline',className='',...props}:ButtonHTMLAttributes<HTMLButtonElement>&{variant?:'default'|'outline'|'ghost'|'danger'}){
  const variants={default:'bg-foreground text-background hover:bg-foreground/90',outline:'border border-input bg-transparent hover:bg-state-hover hover:text-foreground',ghost:'hover:bg-state-hover hover:text-foreground',danger:'border border-input bg-transparent text-destructive hover:bg-destructive/10'};
  return <button type="button" className={`inline-flex min-h-8 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${focus} ${variants[variant]} ${className}`} {...props}/>;
}
/** Router page tabs: one look for the active tab, wherever the tab row is rendered. */
export function Tab({active,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{active:boolean}){
  return <Button variant="ghost" aria-pressed={active} className={`rounded-b-none border-b-2 ${active?'border-foreground text-foreground':'border-transparent text-muted-foreground'}`} {...props}/>;
}
export const tabRow='flex flex-wrap gap-1 border-b border-border';
export function Input({className='',...props}:InputHTMLAttributes<HTMLInputElement>){return <input className={`${control} ${focus} h-9 px-3 py-2 ${className}`} {...props}/>;}
export function Textarea({className='',...props}:TextareaHTMLAttributes<HTMLTextAreaElement>){return <textarea className={`${control} ${focus} min-h-20 resize-y px-3 py-2 ${className}`} {...props}/>;}
export function Switch({checked,onCheckedChange,className='',...props}:Omit<ButtonHTMLAttributes<HTMLButtonElement>,'onChange'> & {ref?:Ref<HTMLButtonElement>;checked:boolean;onCheckedChange:(checked:boolean)=>void}){
  const state=checked?'checked':'unchecked';
  return <button {...props} type="button" role="switch" aria-checked={checked} data-state={state} onClick={()=>onCheckedChange(!checked)} className={`peer inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-input shadow-xs outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-foreground data-[state=unchecked]:border-input data-[state=unchecked]:bg-muted ${focus} ${className}`}>
    <span aria-hidden="true" data-state={state} className="pointer-events-none block size-3 rounded-full bg-background ring-0 transition-transform data-[state=checked]:translate-x-3 data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-foreground"/>
  </button>;
}
export function SettingRow({id,title,description,children}:{id?:string;title:string;description?:string;children:ReactNode}){
  return <div className="flex items-center justify-between gap-6 py-3"><div className="min-w-0 flex-1 space-y-1"><label htmlFor={id} className="block text-sm font-medium leading-5">{title}</label>{description?<p className="max-w-prose text-xs leading-5 text-muted-foreground">{description}</p>:null}</div><div className="shrink-0">{children}</div></div>;
}
export function Section({title,description,children,first=false,titleHidden=false}:{title:string;description?:string;children:ReactNode;first?:boolean;/** 'title' keeps the description visible. */titleHidden?:boolean|'title'}){
  return <section className={first||titleHidden?'space-y-3':'space-y-3 border-t border-border pt-5'}><div className={titleHidden===true?'sr-only':'space-y-1'}><h3 className={titleHidden?'sr-only':'text-sm font-medium leading-5'}>{title}</h3>{description?<p className="text-xs leading-5 text-muted-foreground">{description}</p>:null}</div>{children}</section>;
}
export function Badge({children}:{children:ReactNode}){return <span className="inline-flex shrink-0 items-center rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs font-medium leading-5 text-muted-foreground">{children}</span>;}

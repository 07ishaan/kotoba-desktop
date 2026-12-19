import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export type DropdownOption = { value:string; label:string };
type DropdownProps = {
  value:string;
  options:DropdownOption[];
  onChange:(value:string)=>void;
  ariaLabel:string;
  className?:string;
};

export default function Dropdown({value,options,onChange,ariaLabel,className=''}:DropdownProps){
  const [open,setOpen]=useState(false);
  const [active,setActive]=useState(Math.max(0,options.findIndex(option=>option.value===value)));
  const root=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const listId=useId();
  const selectedIndex=Math.max(0,options.findIndex(option=>option.value===value));
  const selected=options[selectedIndex];

  useEffect(()=>{
    if(!open)return;
    const onPointerDown=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
    const onEscape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);trigger.current?.focus();}};
    document.addEventListener('pointerdown',onPointerDown);
    document.addEventListener('keydown',onEscape);
    return()=>{document.removeEventListener('pointerdown',onPointerDown);document.removeEventListener('keydown',onEscape);};
  },[open]);

  useEffect(()=>{
    if(!open)return;
    const option=document.getElementById(listId+'-'+active);
    const menu=option?.parentElement;
    if(!option||!menu)return;
    const top=option.offsetTop-menu.scrollTop;
    if(top<0)menu.scrollTop+=top;
    else if(top+option.offsetHeight>menu.clientHeight)menu.scrollTop+=top+option.offsetHeight-menu.clientHeight;
  },[open,active,listId]);

  function choose(index:number){
    const option=options[index];
    if(!option)return;
    onChange(option.value);
    setActive(index);
    setOpen(false);
    trigger.current?.focus();
  }

  function handleKeyDown(event:React.KeyboardEvent<HTMLButtonElement>){
    if(event.key==='Tab')setOpen(false);
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      if(!open){setActive(selectedIndex);setOpen(true);return;}
      const direction=event.key==='ArrowDown'?1:-1;
      setActive(index=>(index+direction+options.length)%options.length);
    }else if((event.key==='Enter'||event.key===' ')&&open){
      event.preventDefault();choose(active);
    }else if(event.key==='Home'&&open){event.preventDefault();setActive(0);}
    else if(event.key==='End'&&open){event.preventDefault();setActive(options.length-1);}
  }

  return <div className={`dropdown ${open?'isOpen':''} ${className}`} ref={root}>
    <button ref={trigger} type="button" className="dropdownTrigger" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} aria-activedescendant={open?`${listId}-${active}`:undefined} onClick={()=>{setActive(selectedIndex);setOpen(value=>!value);}} onKeyDown={handleKeyDown}>
      <span>{selected?.label||value}</span><ChevronDown size={14} aria-hidden="true"/>
    </button>
    {open&&<div id={listId} className="dropdownMenu" role="listbox" aria-label={ariaLabel}>
      {options.map((option,index)=><button id={`${listId}-${index}`} key={option.value} type="button" role="option" aria-selected={option.value===value} tabIndex={-1} className={`dropdownOption ${index===active?'isActive':''}`} onMouseEnter={()=>setActive(index)} onClick={()=>choose(index)}>
        <span className="dropdownOptionLabel">{option.label}</span><span className="dropdownOptionCheckSlot" aria-hidden="true">{option.value===value&&<Check className="dropdownOptionCheck" size={14} strokeWidth={2.5}/>}</span>
      </button>)}
    </div>}
  </div>;
}

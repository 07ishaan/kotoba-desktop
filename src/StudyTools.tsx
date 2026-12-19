import { useState } from 'react';
import { BookmarkPlus, X } from 'lucide-react';
import Dropdown from './Dropdown';

type Kind='vocabulary'|'grammar'|'kanji';
type Entry={data:Record<string,string>;learned:boolean};
const levels=['N5','N4','N3','N2','N1'];
const choices=(labels:string[])=>labels.map(label=>({label,value:label}));
const title=(item:Entry)=>item.data.word||item.data.structure||item.data.character||'';
const collator=new Intl.Collator('ja');

export function StudyLink({onPick}:{onPick:(kind:Kind,selection:string)=>void}){
  const [selection,setSelection]=useState<string|null>(null);
  if(selection!==null)return <span className="studyPick" role="group" aria-label="Add to study list">
    {(['vocabulary','grammar','kanji'] as const).map(kind=>
      <button key={kind} onClick={()=>onPick(kind,selection)}>{kind}</button>)}
    <button aria-label="Cancel study entry" onClick={()=>setSelection(null)}><X size={14}/></button>
  </span>;
  return <button title="Select text in this reply to use as the entry" onMouseDown={event=>event.preventDefault()} onClick={event=>{
    const range=window.getSelection();
    const bubble=event.currentTarget.closest('.msgBody')?.querySelector('.bubble');
    setSelection(range && bubble?.contains(range.anchorNode) && bubble.contains(range.focusNode)?range.toString().trim():'');
  }}><BookmarkPlus size={14}/> Study</button>;
}

export const defaults={level:'All levels',status:'Any status',sort:'Recent'};
export function LibraryFilters({value,change}:{value:typeof defaults;change:(value:typeof defaults)=>void}){
  return <div className="libraryFilters">
    <Dropdown ariaLabel="Filter by JLPT" value={value.level} options={choices(['All levels',...levels,'Unrated'])} onChange={level=>change({...value,level})}/>
    <Dropdown ariaLabel="Learning status" value={value.status} options={choices(['Any status','Learning','Learned'])} onChange={status=>change({...value,status})}/>
    <Dropdown ariaLabel="Sort entries" value={value.sort} options={choices(['Recent','Japanese','By level'])} onChange={sort=>change({...value,sort})}/>
  </div>;
}
function rank(item:Entry){
  const index=levels.indexOf(item.data.jlpt?.toUpperCase());
  return index<0?levels.length:index;
}
export function filterEntries<T extends Entry>(items:T[],query:string,filters:typeof defaults){
  const needle=query.trim().toLowerCase();
  const result=items.filter(item=>
    (filters.level===defaults.level || (levels[rank(item)]??'Unrated')===filters.level) &&
    (filters.status===defaults.status || item.learned===(filters.status==='Learned')) &&
    (!needle || Object.values(item.data).some(v=>String(v).toLowerCase().includes(needle))));
  if(filters.sort!==defaults.sort)result.sort((a,b)=>
    (filters.sort==='By level'?rank(a)-rank(b):0)||collator.compare(title(a),title(b)));
  return result;
}

export function LevelProgress({items}:{items:Entry[]}){
  return <section className="formCard levelProgress">
    <h2>Learned by JLPT level</h2>
    <p className="fieldHint">Vocabulary, grammar and kanji in your study lists</p>
    {[...levels,'Unrated'].map((label,i)=>{
      const group=items.filter(item=>rank(item)===i);
      if(i===levels.length&&!group.length)return null;
      const count=group.filter(item=>item.learned).length;
      return <div key={label}><strong>{label}</strong><progress aria-label={label} value={count} max={group.length||1}/><span>{count} / {group.length}</span></div>;
    })}
  </section>;
}

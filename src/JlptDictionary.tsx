import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpenText, BookmarkPlus, Search } from 'lucide-react';
import './jlpt-dictionary.css';

export type Level='N5'|'N4'|'N3'|'N2'|'N1';
export type Category='vocabulary'|'kanji'|'grammar';
type Example={ja?:string;furigana?:string;en?:string};
type Entry={id:string;level:string;word?:string;reading?:string;romaji?:string;meanings?:string[];pos?:string[];examples?:Example[];character?:string;strokes?:number;grade?:number;radical?:string;onyomi?:string[];kunyomi?:string[];nanori?:string[];words?:string[];pattern?:string;meaning?:string;formation?:string;tags?:string[];notes?:string};
type Props={onSave:(kind:Category,id:string,data:Record<string,string>)=>Promise<void>};
const levels:Level[]=['N5','N4','N3','N2','N1'];
const categories:{id:Category;label:string}[]=[{id:'vocabulary',label:'Vocabulary'},{id:'kanji',label:'Kanji'},{id:'grammar',label:'Grammar'}];
type Loader=()=>Promise<{default:unknown}>;
const sources:Record<Category,Record<Level,Loader>>={
 vocabulary:{N5:()=>import('./data/jlpt/vocab/n5.json'),N4:()=>import('./data/jlpt/vocab/n4.json'),N3:()=>import('./data/jlpt/vocab/n3.json'),N2:()=>import('./data/jlpt/vocab/n2.json'),N1:()=>import('./data/jlpt/vocab/n1.json')},
 kanji:{N5:()=>import('./data/jlpt/kanji/n5.json'),N4:()=>import('./data/jlpt/kanji/n4.json'),N3:()=>import('./data/jlpt/kanji/n3.json'),N2:()=>import('./data/jlpt/kanji/n2.json'),N1:()=>import('./data/jlpt/kanji/n1.json')},
 grammar:{N5:()=>import('./data/jlpt/grammar/n5.json'),N4:()=>import('./data/jlpt/grammar/n4.json'),N3:()=>import('./data/jlpt/grammar/n3.json'),N2:()=>import('./data/jlpt/grammar/n2.json'),N1:()=>import('./data/jlpt/grammar/n1.json')},
};
const counts:Record<Category,Record<Level,number>>={
 vocabulary:{N5:674,N4:630,N3:1659,N2:1778,N1:3070},
 kanji:{N5:84,N4:169,N3:387,N2:398,N1:1345},
 grammar:{N5:81,N4:98,N3:101,N2:123,N1:123},
};
const joined=(values?:string[])=>values?.join('、')||'';
function FuriganaText({text}:{text:string}):ReactNode{
 return text.split(/(\{[^{}|]+\|[^{}|]+\})/g).map((part,index)=>{
  const match=part.match(/^\{([^{}|]+)\|([^{}|]+)\}$/);
  return match?<ruby key={index}>{match[1]}<rt>{match[2]}</rt></ruby>:part;
 });
}
function learningData(category:Category,entry:Entry):Record<string,string>{
 const firstExample=entry.examples?.[0];
 if(category==='vocabulary')return{word:entry.word||'',reading:entry.reading||'',meaning:joined(entry.meanings),partOfSpeech:joined(entry.pos),example:firstExample?.ja||'',exampleTranslation:firstExample?.en||'',jlpt:entry.level,notes:`OpenJLPT entry ${entry.id}`};
 if(category==='kanji')return{character:entry.character||'',onyomi:joined(entry.onyomi),kunyomi:joined(entry.kunyomi),meanings:joined(entry.meanings),exampleWords:joined(entry.words),exampleSentence:'',jlpt:entry.level,strokeCount:String(entry.strokes||''),notes:`OpenJLPT entry ${entry.id}`};
 return{structure:entry.pattern||'',meaning:entry.meaning||'',explanation:entry.notes||'',jlpt:entry.level,example:firstExample?.ja||'',translation:firstExample?.en||'',similar:'',commonMistakes:''};
}
export async function getJlptLearningEntries(category:Category,level:Level){
 const module=await sources[category][level]();
 return (module.default as Entry[]).map(entry=>({id:`openjlpt-${category}-${entry.id}`,kind:category,data:learningData(category,entry),learned:false}));
}
export default function JlptDictionary({onSave}:Props){
 const [category,setCategory]=useState<Category>('vocabulary');
 const [level,setLevel]=useState<Level>('N5');
 const [query,setQuery]=useState('');
 const [items,setItems]=useState<Entry[]>([]);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const [visible,setVisible]=useState(60);
 const [savingId,setSavingId]=useState('');
 const [savedIds,setSavedIds]=useState<Set<string>>(()=>new Set());
 useEffect(()=>{let current=true;setLoading(true);setError('');setItems([]);sources[category][level]().then(module=>{if(current){setItems(module.default as Entry[]);setLoading(false);}}).catch(reason=>{if(current){setError(String(reason));setLoading(false);}});return()=>{current=false;};},[category,level]);
 const filtered=useMemo(()=>{const needle=query.trim().toLocaleLowerCase();if(!needle)return items;return items.filter(entry=>[entry.word,entry.reading,entry.romaji,entry.character,entry.pattern,entry.meaning,entry.formation,entry.notes,...(entry.meanings||[]),...(entry.pos||[]),...(entry.onyomi||[]),...(entry.kunyomi||[]),...(entry.words||[]),...(entry.tags||[])].filter(Boolean).join(' ').toLocaleLowerCase().includes(needle));},[items,query]);
 useEffect(()=>setVisible(60),[category,level,query]);
 async function save(entry:Entry){const id=`openjlpt-${category}-${entry.id}`;setSavingId(id);try{await onSave(category,id,learningData(category,entry));setSavedIds(old=>new Set(old).add(id));}catch{}finally{setSavingId('');}}
 return <section className="contentPage jlptDictionary"><div className="jlptHeading"><div><div className="eyebrow">REFERENCE LIBRARY · N5 TO N1</div><h1>JLPT Dictionary</h1><p>Browse level-organized vocabulary, kanji, and grammar. Save useful entries to your personal study lists.</p></div><div className="jlptTotals"><b>7,811 words</b><b>2,383 kanji</b><b>526 grammar points</b></div></div>
  <div className="jlptSourceNote"><BookOpenText size={18}/><p><strong>Community reference lists, not official test specifications.</strong> JLPT organizers do not publish current item-by-item lists. These level assignments are community approximations. <a href="https://github.com/evanclan/OpenJLPT/tree/0d1d3410bec90bd4098a7c72de820543bec4f707c" target="_blank" rel="noreferrer">OpenJLPT source</a> · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">CC BY-SA 4.0 license</a> · <a href="https://github.com/evanclan/OpenJLPT/blob/0d1d3410bec90bd4098a7c72de820543bec4f707c/NOTICE.md" target="_blank" rel="noreferrer">Full attribution</a> · <a href="https://www.jlpt.jp/e/reference/pdf/guidebook_s_e.pdf" target="_blank" rel="noreferrer">JLPT guidebook</a></p></div>
  <div className="jlptToolbar"><div className="jlptCategoryTabs" role="tablist" aria-label="Dictionary category">{categories.map(option=><button key={option.id} type="button" role="tab" aria-selected={category===option.id} className={category===option.id?'selected':''} onClick={()=>setCategory(option.id)}>{option.label}<span>{counts[option.id][level].toLocaleString()}</span></button>)}</div><div className="jlptLevelTabs" aria-label="JLPT level">{levels.map(option=><button key={option} type="button" aria-pressed={level===option} className={level===option?'selected':''} onClick={()=>setLevel(option)}>{option}</button>)}</div><label className="jlptSearch"><Search size={16}/><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search Japanese, reading, or English"/><span>{filtered.length.toLocaleString()}</span></label></div>
  {loading?<div className="jlptEmpty">Loading {level} {category}…</div>:error?<div className="jlptEmpty">Could not load this bundled reference list: {error}</div>:filtered.length===0?<div className="jlptEmpty">No {category} entries match “{query}”.</div>:<><div className="jlptResults">{filtered.slice(0,visible).map(entry=><article className="jlptEntry" key={entry.id}><div className="jlptEntryMain"><div className="jlptEntryTitle"><div>{category==='vocabulary'?entry.word:category==='kanji'?entry.character:entry.pattern}</div><span>{entry.level}</span></div>{category==='vocabulary'&&<><p className="jlptReading">{entry.reading}{entry.romaji?` · ${entry.romaji}`:''}</p><p className="jlptMeaning">{joined(entry.meanings)}</p>{entry.pos&&entry.pos.length>0&&<small className="jlptMeta">{joined(entry.pos)}</small>}</>}{category==='kanji'&&<><p className="jlptMeaning">{joined(entry.meanings)}</p><p className="jlptReadings"><span>音 {joined(entry.onyomi)||'—'}</span><span>訓 {joined(entry.kunyomi)||'—'}</span></p><small className="jlptMeta">{entry.strokes} strokes{entry.radical?` · radical ${entry.radical}`:''}{entry.grade?` · school grade ${entry.grade}`:''}</small>{entry.words&&entry.words.length>0&&<small className="jlptExamples">Words: {joined(entry.words)}</small>}</>}{category==='grammar'&&<><p className="jlptMeaning">{entry.meaning}</p>{entry.formation&&<p className="jlptFormation"><b>Formation</b> {entry.formation}</p>}{entry.notes&&<p className="jlptNotes">{entry.notes}</p>}{entry.tags&&entry.tags.length>0&&<small className="jlptMeta">{entry.tags.join(' · ')}</small>}</>}</div>
   {entry.examples&&entry.examples.length>0&&<details className="jlptExamples"><summary>{entry.examples.length} example{entry.examples.length===1?'':'s'}</summary>{entry.examples.map((example,index)=><div className="jlptExample" key={`${entry.id}-${index}`}><p><FuriganaText text={example.furigana||example.ja||''}/></p>{example.en&&<small>{example.en}</small>}</div>)}</details>}
   <button className="jlptSave" type="button" disabled={savedIds.has(`openjlpt-${category}-${entry.id}`)||savingId===`openjlpt-${category}-${entry.id}`} onClick={()=>void save(entry)}><BookmarkPlus size={15}/>{savedIds.has(`openjlpt-${category}-${entry.id}`)?'Saved to study list':savingId===`openjlpt-${category}-${entry.id}`?'Saving…':'Add to study list'}</button>
  </article>)}</div>{visible<filtered.length&&<button className="jlptLoadMore" type="button" onClick={()=>setVisible(count=>count+60)}>Show more · {Math.min(60,filtered.length-visible).toLocaleString()} of {filtered.length.toLocaleString()}</button>}</>}
 </section>;
}

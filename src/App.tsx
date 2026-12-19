import {AudioDevices, microphoneConstraints, routeAudio} from './AudioDevices';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { confirm as confirmDialog, open as openFileDialog, save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { Rating } from 'ts-fsrs';
import { AudioLines, BookOpenText, Bot, CircleHelp, Copy, Download, ImagePlus, Languages, Mic, MicOff, MessageSquare, Pause, Play, Plus, RotateCcw, Save, Settings, SlidersHorizontal, Sparkles, Trash2, Upload, Volume2, WandSparkles, X } from 'lucide-react';
import Dropdown from './Dropdown';
import { getFsrsScheduler } from './fsrs';
import type { FSRSCard, SavedFSRSCard } from './fsrs';
import JlptDictionary, { getJlptLearningEntries } from './JlptDictionary';
import './audio.css';
import './chat-layout.css';
import './fsrs.css';
import './add-entry.css';

type Correction={corrected:string;natural:string;explanation:string;grammar:string;example:string;wasCorrect:boolean};
type Msg = { id:string; role:'user'|'assistant'; content:string; translation?:string; note?:string; native?:string; audio?:string; correction?:Correction; usage?:{promptTokens:number;completionTokens:number;totalTokens:number;model:string} };
type Character = { id:string; name:string; target_language:string; native_language:string; personality:string; learner_level:string; extra_rules:string[]; voice_profile:string; voice_speaker?:string; voice_description?:string; avatar_data_url?:string; reference_audio_id?:string; reference_audio_name?:string; reference_audio_text?:string };
type TtsModel = { id:string; name:string; family:string; repo:string; size:string; description:string; installed:boolean; recommended?:boolean; default?:boolean };
type ModelDownloadProgress={modelId:string;downloadedBytes:number;totalBytes:number;percent:number;status:string};
type SavedChat = {id:string;title:string;language:string;level:string;updated_at:string};
type LearnKind='vocabulary'|'grammar'|'kanji';
type LearningItem={id:string;kind:LearnKind;data:Record<string,string>;learned:boolean;updatedAt:string;schedule?:{version:string;card:SavedFSRSCard}|null};
type StudyProgress={studySeconds:number;speakingSeconds:number;listeningSeconds:number;streakDays:number;daily:{day:string;studySeconds:number;speakingSeconds:number;listeningSeconds:number;totalSeconds:number}[]};
const initialCharacter:Character = {id:'character-default',name:'Haruka',target_language:'Japanese',native_language:'English',personality:'Warm, patient, playful and encouraging. Stay in character.',learner_level:'N3',extra_rules:[],voice_profile:'Default',voice_speaker:'Ono_Anna'};
const qwenSpeakers=['Vivian','Serena','Uncle_Fu','Dylan','Eric','Ryan','Aiden','Ono_Anna','Sohee'];
function hydrateCharacterLibrary(settings:any){
 const current:Character={...initialCharacter,...(settings?.character&&typeof settings.character==='object'?settings.character:{})};
 const saved:Character[]=Array.isArray(settings?.characters)?settings.characters.filter((item:any)=>item&&typeof item==='object').map((item:any,index:number)=>({...initialCharacter,...item,id:typeof item.id==='string'&&item.id?item.id:`character-${index+1}`} as Character)):[];
 if(current.id&&!saved.some(item=>item.id===current.id))saved.push(current);
 if(!saved.length)saved.push(current);
 const activeId=saved.some(item=>item.id===settings?.active_character_id)?settings.active_character_id:saved.some(item=>item.id===current.id)?current.id:saved[0].id;
 return {characters:saved,activeCharacterId:activeId,character:saved.find(item=>item.id===activeId)||saved[0]};
}
const modelCatalog:TtsModel[] = [
 {id:'qwen3-tts-1.7b-base',name:'Qwen3-TTS 1.7B Base',family:'Qwen3-TTS',repo:'Qwen/Qwen3-TTS-12Hz-1.7B-Base',size:'~4–7 GB',description:'Default voice-cloning model. Recommended for reference-audio speech.',installed:false,recommended:true,default:true},
 {id:'chatterbox-multilingual',name:'Chatterbox Multilingual',family:'Chatterbox',repo:'ResembleAI/chatterbox',size:'~3–5 GB',description:'Multilingual voice-cloning engine with reference-audio support.',installed:false},
 {id:'qwen3-tts-0.6b-custom',name:'Qwen3-TTS 0.6B CustomVoice',family:'Qwen3-TTS',repo:'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice',size:'~2–4 GB',description:'Lighter Qwen model with built-in speaker styles.',installed:false},
 {id:'qwen3-tts-1.7b-custom',name:'Qwen3-TTS 1.7B CustomVoice',family:'Qwen3-TTS',repo:'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',size:'~4–7 GB',description:'Higher-capacity custom voice and instruction control.',installed:false},
 {id:'qwen3-tts-1.7b-design',name:'Qwen3-TTS 1.7B VoiceDesign',family:'Qwen3-TTS',repo:'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign',size:'~4–7 GB',description:'Create a voice from a natural-language description.',installed:false},
];
const defaultTtsModel='qwen3-tts-1.7b-base';
const languages:[string,string][]=[['ja','Japanese'],['en','English'],['zh','Chinese'],['ko','Korean'],['fr','French'],['de','German'],['es','Spanish'],['hi','Hindi'],['it','Italian'],['pt','Portuguese'],['ru','Russian'],['ar','Arabic'],['tr','Turkish']];
const practiceModes:[string,string][]=[['free','Free conversation'],['immersion','Japanese immersion'],['grammar','Grammar practice'],['vocabulary','Vocabulary practice'],['roleplay','Roleplay'],['interview','Interview practice'],['jlpt','JLPT preparation'],['daily','Daily conversation'],['listening','Listening practice']];
const correctionLevels:[string,string][]=[['none','Off'],['light','Light'],['balanced','Balanced'],['detailed','Detailed']];
const learningFields:Record<LearnKind,string[]>={vocabulary:['word','reading','meaning','partOfSpeech','example','exampleTranslation','jlpt','notes'],grammar:['structure','meaning','explanation','jlpt','example','translation','similar','commonMistakes'],kanji:['character','onyomi','kunyomi','meanings','exampleWords','exampleSentence','jlpt','strokeCount','notes']};
const learningTitles:Record<LearnKind,string>={vocabulary:'Vocabulary',grammar:'Grammar',kanji:'Kanji'};
const uid=()=>crypto.randomUUID();
const localDay=()=>{const date=new Date();return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;};
const durationLabel=(seconds:number)=>seconds>=3600?`${Math.floor(seconds/3600)}h ${Math.floor(seconds%3600/60)}m`:seconds>=60?`${Math.floor(seconds/60)}m`:`${seconds}s`;
const fileSizeLabel=(bytes:number)=>bytes>=1024**3?`${(bytes/1024**3).toFixed(1)} GB`:bytes>=1024**2?`${(bytes/1024**2).toFixed(0)} MB`:`${Math.max(0,bytes/1024).toFixed(0)} KB`;
import {StudyLink, LibraryFilters, LevelProgress, defaults, filterEntries} from './StudyTools';
import Twilight from './Twilight';

export default function App(){
 const [historySearch,setHistorySearch]=useState('');
 const [filters,setFilters]=useState(defaults);
 const [manageFiles,setManageFiles]=useState(false);
 function studyReply(m:Msg,kind:LearnKind,selection:string){
   const translation=showNative?(m.translation||m.native||''):'';
   const fields:Record<string,string>=kind==='kanji'
     ? {character:Array.from(selection||m.content).find(char=>/\p{Script=Han}/u.test(char))||'',exampleSentence:m.content}
     : kind==='grammar'?{structure:selection,example:m.content,translation}
     : {word:selection,example:m.content,exampleTranslation:translation};
   setLearningDraft({...fields,_learned:'false'});
   setLearningId('');setReviewActive(false);setLearningSearch('');setFilters(defaults);
   setShowAddEntryOptions(false);setPage(kind);void loadLearning(kind);
 }
 const [page,setPage]=useState<'chat'|'voices'|'characters'|'settings'|'history'|'vocabulary'|'grammar'|'kanji'|'dictionary'|'progress'>('chat');
 const [character,setCharacter]=useState(initialCharacter);
 const [characters,setCharacters]=useState<Character[]>([initialCharacter]);
 const [activeCharacterId,setActiveCharacterId]=useState(initialCharacter.id);
 const [messages,setMessages]=useState<Msg[]>([]);
 const [chatId,setChatId]=useState(uid);
 const [chats,setChats]=useState<SavedChat[]>([]);
 const [learningItems,setLearningItems]=useState<LearningItem[]>([]);
 const [learningDraft,setLearningDraft]=useState<Record<string,string>>({});
 const [learningId,setLearningId]=useState('');
 const [learningSearch,setLearningSearch]=useState('');
 const [learningListLimit,setLearningListLimit]=useState(60);
 const [importJlptLevel,setImportJlptLevel]=useState('all');
 const [showAddEntryOptions,setShowAddEntryOptions]=useState(false);
 const [dictionaryImportLevel,setDictionaryImportLevel]=useState('');
 const [reviewActive,setReviewActive]=useState(false);
 const [reviewIndex,setReviewIndex]=useState(0);
 const [reviewQueue,setReviewQueue]=useState<string[]>([]);
 const [reviewAnswerShown,setReviewAnswerShown]=useState(false);
 const [reviewSaving,setReviewSaving]=useState(false);
 const [studyProgress,setStudyProgress]=useState<StudyProgress>({studySeconds:0,speakingSeconds:0,listeningSeconds:0,streakDays:0,daily:[]});
 const [draft,setDraft]=useState('');
 const [busy,setBusy]=useState(false);
 const [correctingId,setCorrectingId]=useState('');
 const [level,setLevel]=useState('N3');
 const [lang,setLang]=useState('ja');
 const [speechLanguage,setSpeechLanguage]=useState('auto');
 const [length,setLength]=useState('normal');
 const [conversationMode,setConversationMode]=useState('free');
 const [correctionIntensity,setCorrectionIntensity]=useState('balanced');
 const [autoPlay,setAutoPlay]=useState(true);
 const [autoSend,setAutoSend]=useState(false);
 const [showNative,setShowNative]=useState(true);
 const [showTokenUsage,setShowTokenUsage]=useState(true);
 const [uiZoom,setUiZoom]=useState(1);
 const [apiKey,setApiKey]=useState('');
 const [aiModel,setAiModel]=useState('openai/gpt-oss-120b');
 const [ttsUrl,setTtsUrl]=useState('http://127.0.0.1:17494');
 const [models,setModels]=useState(modelCatalog);
 const [downloadProgress,setDownloadProgress]=useState<Record<string,ModelDownloadProgress>>({});
 const [selectedModel,setSelectedModel]=useState(defaultTtsModel);
 const [workerRunning,setWorkerRunning]=useState(false);
 const [workerInstalled,setWorkerInstalled]=useState(false);
 const [workerBusy,setWorkerBusy]=useState(false);
 const [workerInstalling,setWorkerInstalling]=useState(false);const [workerPartial,setWorkerPartial]=useState(false);
 const installEngine=useRef('');
 const [workerStatus,setWorkerStatus]=useState('Worker not checked');
 const [voicePreviewText,setVoicePreviewText]=useState('こんにちは、今日はいい天気ですね。よろしくお願いします。');
 const [notice,setNotice]=useState('');
 const [avatarCropSource,setAvatarCropSource]=useState('');
 const [avatarCropX,setAvatarCropX]=useState(50);
 const [avatarCropY,setAvatarCropY]=useState(50);
 const [avatarCropZoom,setAvatarCropZoom]=useState(1);
 const [avatarCropDimensions,setAvatarCropDimensions]=useState({width:0,height:0});
 const avatarCropImage=useRef<HTMLImageElement|null>(null);
 const [recording,setRecording]=useState(false);
 const [recordingSeconds,setRecordingSeconds]=useState(0);
 const recorder=useRef<MediaRecorder|null>(null); const chunks=useRef<Blob[]>([]);
 const cancelRecordingRef=useRef(false);const recordingTimer=useRef<ReturnType<typeof setInterval>|null>(null);
 const audioRef=useRef<HTMLAudioElement|null>(null);const audioCache=useRef(new Map<string,string>());const audioBlobCache=useRef(new Map<string,Blob>());const activeAudioBlob=useRef<Blob|null>(null);
 const playbackElement=useRef<HTMLAudioElement|null>(null);
 const [voiceStage,setVoiceStage]=useState('');
 const [voiceError,setVoiceError]=useState('');
 const voiceQueue=useRef(Promise.resolve());
 const activeKey=useRef('');
 const profile=JSON.stringify([character.id,character.reference_audio_id,character.reference_audio_text?.trim(),character.voice_description,character.voice_speaker,selectedModel,lang,ttsUrl,chatId]);
 const liveProfile=useRef(profile);
 useEffect(()=>{
  liveProfile.current=profile;
  playbackRequest.current++;
  const audio=audioRef.current;
  if(audio){flushAudioListeningSegment();audio.onpause=audio.onplay=audio.onended=audio.onerror=audio.onloadedmetadata=audio.ontimeupdate=null;audio.pause();}
  activeKey.current='';audioRef.current=null;activeAudioBlob.current=null;
  setActiveAudioId('');setAudioPlaying(false);setAudioLoadingId('');setVoiceError('');
 },[profile]);
 const playbackRequest=useRef(0);const workerStarts=useRef(new Map<string,Promise<void>>());
 const lastStudyInteraction=useRef(Date.now());
 const recordingStartedAt=useRef<number|null>(null);const audioSegmentStartedAt=useRef<number|null>(null);
 const [activeAudioId,setActiveAudioId]=useState('');const [audioLoadingId,setAudioLoadingId]=useState('');
 const [audioPlaying,setAudioPlaying]=useState(false);const [audioCurrent,setAudioCurrent]=useState(0);
 const [audioDuration,setAudioDuration]=useState(0);const [audioVolume,setAudioVolume]=useState(0.85);
 const [playbackSpeed,setPlaybackSpeed]=useState(0.8);
 const [generatedAudioSpeed,setGeneratedAudioSpeed]=useState(1);
 const bottom=useRef<HTMLDivElement>(null);
 const selected=useMemo(()=>models.find(m=>m.id===selectedModel)!,[models,selectedModel]);
 const avatarCropScale=avatarCropDimensions.width?Math.max(260/avatarCropDimensions.width,260/avatarCropDimensions.height)*avatarCropZoom:1;
 const avatarCropWidth=avatarCropDimensions.width*avatarCropScale;
 const avatarCropHeight=avatarCropDimensions.height*avatarCropScale;
 useEffect(()=>{bottom.current?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});},[messages,busy]);
 useEffect(()=>{
  let current=true;
  invoke<boolean>('worker_install_partial',{engine:selectedModel}).then(partial=>{if(current)setWorkerPartial(partial);}).catch(()=>{if(current)setWorkerPartial(false);});
  return()=>{current=false;};
 },[selectedModel,workerBusy]);
 useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(current=>current===notice?'':current),5000);return()=>window.clearTimeout(timer);},[notice]);
 useEffect(()=>{if(audioRef.current)audioRef.current.playbackRate=generatedAudioSpeed*(selectedModel==='chatterbox-multilingual'?playbackSpeed:1);},[playbackSpeed,generatedAudioSpeed,selectedModel]);
 useEffect(()=>{document.documentElement.style.zoom=String(uiZoom);return()=>{document.documentElement.style.zoom='';};},[uiZoom]);
 useEffect(()=>()=>{flushAudioListeningSegment();const audio=audioRef.current;if(audio){audio.onplay=null;audio.onpause=null;audio.onended=null;audio.ontimeupdate=null;audio.pause();}for(const url of audioCache.current.values())URL.revokeObjectURL(url);audioCache.current.clear();audioBlobCache.current.clear();activeAudioBlob.current=null;},[]);
 useEffect(()=>{let current=true;invoke<boolean>('worker_installed',{engine:selectedModel}).then(value=>{if(current)setWorkerInstalled(value);}).catch(()=>{if(current)setWorkerInstalled(false);});invoke<any>('worker_health',{engine:selectedModel}).then(()=>{if(current)setWorkerRunning(true);}).catch(()=>{if(current)setWorkerRunning(false);});return()=>{current=false;};},[selectedModel]);
 useEffect(()=>{if(page!=='voices'||!workerRunning)return;let current=true;const poll=async()=>{try{const status=await invoke<any>('worker_health',{engine:selectedModel});if(!current)return;setWorkerRunning(true);const device=status.device==='cpu'?'CPU mode (slower)':status.device||'device ready';const memory=status.gpu_memory?` · VRAM ${fileSizeLabel(status.gpu_memory.allocated_bytes)} / ${fileSizeLabel(status.gpu_memory.total_bytes)}`:'';const loading=status.loading_model?` · Loading ${status.loading_model}`:'';const error=status.last_load_error?` · Load error: ${status.last_load_error}`:'';setWorkerStatus(`Worker ready${status.model_loaded?' · model loaded':''}${loading} · ${device}${memory}${error}`);}catch(error){if(current){setWorkerRunning(false);setWorkerStatus(String(error));}}};void poll();const timer=setInterval(()=>void poll(),1500);return()=>{current=false;clearInterval(timer);};},[page,workerRunning,selectedModel]);
 useEffect(()=>{invoke<any>('load_settings').then(async s=>{if(s.api_key)setApiKey(s.api_key);if(s.ai_model)setAiModel(s.ai_model);if(s.tts_url)setTtsUrl(s.tts_url);if(s.show_token_usage!==undefined)setShowTokenUsage(Boolean(s.show_token_usage));if(s.generated_audio_speed!==undefined)setGeneratedAudioSpeed(Number(s.generated_audio_speed));if(s.ui_zoom!==undefined)setUiZoom(Number(s.ui_zoom));if(localStorage.getItem('kotoba-qwen-base-default-v1')!=='1'){setSelectedModel(defaultTtsModel);try{await invoke('save_settings',{settings:{...s,selected_model:defaultTtsModel}});localStorage.setItem('kotoba-qwen-base-default-v1','1');}catch(e){setNotice('Could not save the Qwen default selection: '+e);}}else if(s.selected_model)setSelectedModel(s.selected_model);const library=hydrateCharacterLibrary(s);setCharacters(library.characters);setActiveCharacterId(library.activeCharacterId);setCharacter(library.character);if(s.auto_play!==undefined)setAutoPlay(s.auto_play);if(s.auto_send!==undefined)setAutoSend(s.auto_send);if(s.playback_speed!==undefined)setPlaybackSpeed(Number(s.playback_speed));if(s.conversation_mode)setConversationMode(s.conversation_mode);if(s.correction_intensity)setCorrectionIntensity(s.correction_intensity);}).catch(e=>setNotice(`Settings: ${e}`)); refreshChats();invoke<string[]>('list_installed_models').then(ids=>setModels(current=>current.map(model=>({...model,installed:ids.includes(model.id)})))).catch(e=>setNotice(`Model catalog: ${e}`));},[]);
 useEffect(()=>{
  const markInteraction=()=>{lastStudyInteraction.current=Date.now();};
  const events:Array<keyof DocumentEventMap>=['pointerdown','keydown','scroll','touchstart'];
  events.forEach(event=>document.addEventListener(event,markInteraction,{passive:true}));
  const timer=setInterval(()=>{
   if(document.visibilityState!=='visible')return;
   const now=Date.now();
   if(recording||audioPlaying||now-lastStudyInteraction.current>45000)return;
   recordActivityTime('study',15);
  },15000);
  return()=>{clearInterval(timer);events.forEach(event=>document.removeEventListener(event,markInteraction));};
 },[recording,audioPlaying,page]);
 async function recordActivityTime(category:'study'|'speaking'|'listening',seconds:number){
  let remaining=Math.max(0,Math.floor(seconds));
  while(remaining>0){const chunk=Math.min(30,remaining);remaining-=chunk;try{await invoke('record_study_time',{day:localDay(),seconds:chunk,category});}catch(error){setNotice(`Study time could not be recorded: ${error}`);return;}}
  if(seconds>0&&page==='progress')invoke<StudyProgress>('get_study_progress',{today:localDay()}).then(setStudyProgress).catch(()=>{});
 }
 function flushAudioListeningSegment(){const started=audioSegmentStartedAt.current;audioSegmentStartedAt.current=null;if(started!==null)void recordActivityTime('listening',(Date.now()-started)/1000);}
 async function refreshChats(){try{setChats(await invoke<SavedChat[]>('list_chats'));}catch(e){setNotice(`History: ${e}`);}}
 async function confirmAction(message:string,okLabel='Confirm'){try{return await confirmDialog(message,{kind:'warning',okLabel,cancelLabel:'Cancel'});}catch(error){setNotice('Could not open confirmation dialog: '+error);return false;}}
 async function removeChat(id:string,title:string){
  if(!await confirmAction(`Delete “${title||'Untitled conversation'}”? This cannot be undone.`))return;
  try{await invoke('delete_chat',{id});setChats(current=>current.filter(chat=>chat.id!==id));if(chatId===id){setChatId(uid());setMessages([]);setDraft('');}setNotice('Conversation deleted');}
  catch(e){setNotice(`Could not delete conversation: ${e}`);}
 }
 async function clearAllChats(){
  if(chats.length===0)return;
  if(!await confirmAction(`Delete all ${chats.length} saved conversations? This cannot be undone.`))return;
  try{const deletingCurrent=chats.some(chat=>chat.id===chatId);await invoke('delete_all_chats');setChats([]);if(deletingCurrent){setChatId(uid());setMessages([]);setDraft('');}setNotice('Chat history deleted');}
  catch(e){setNotice(`Could not clear chat history: ${e}`);}
 }
 async function persistChat(id:string,title:string,items:Msg[]){await invoke('save_chat',{chat:{id,title,languageCode:lang,learnerLevel:level,messages:items}});}
 async function openChat(id:string){try{const c=await invoke<any>('load_chat',{id});setChatId(c.id);setMessages(c.messages||[]);setLang(c.language||'ja');setLevel(c.level||'N3');setPage('chat');}catch(e){setNotice(`Could not open conversation: ${e}`);}}
 const learningKind:LearnKind|null=page==='vocabulary'||page==='grammar'||page==='kanji'?page:null;
 async function loadLearning(kind:LearnKind){try{const loaded=await invoke<LearningItem[]>('list_learning_items',{kind});setLearningItems(current=>[...current.filter(item=>item.kind!==kind),...loaded]);}catch(e){setNotice(`Could not load ${kind}: ${e}`);}}
 async function importTextLearning(){if(!learningKind)return;try{const path=await openFileDialog({title:`Import ${learningTitles[learningKind]} text file`,multiple:false,directory:false,filters:[{name:'UTF-8 text files',extensions:['txt']}]});if(!path||Array.isArray(path))return;const levelLabel=importJlptLevel==='all'?'all levels':importJlptLevel;if(!await confirmAction(`Import ${learningTitles[learningKind].toLowerCase()} from this .txt file for ${levelLabel}? Entries without a matching JLPT level will be skipped.`))return;const count=await invoke<number>('import_text_learning',{kind:learningKind,filePath:path,jlptLevel:importJlptLevel});await loadLearning(learningKind);setNotice(`Imported ${count} ${learningTitles[learningKind].toLowerCase()} entries from text file`);}catch(e){setNotice(`Could not import text file: ${e}`);}}
 async function exportTextLearning(){if(!learningKind)return;try{const path=await saveFileDialog({title:`Export ${learningTitles[learningKind]} as text`,defaultPath:`kotoba-${learningKind}.txt`,filters:[{name:'UTF-8 text files',extensions:['txt']}]});if(!path)return;const saved=await invoke<string>('export_text_learning',{kind:learningKind,filePath:path});setNotice(`${learningTitles[learningKind]} exported to ${saved}`);}catch(e){setNotice(`Could not export text file: ${e}`);}}
 async function saveDictionaryEntry(kind:LearnKind,id:string,data:Record<string,string>){try{await invoke('save_learning_item',{item:{id,kind,data,learned:false}});await loadLearning(kind);setNotice(`Added entry to your ${learningTitles[kind].toLowerCase()} study list`);}catch(error){setNotice(`Could not save dictionary entry: ${error}`);throw error;}}
 async function addJlptLevel(level:'N5'|'N4'|'N3'|'N2'|'N1'){if(!learningKind||dictionaryImportLevel)return;const kind=learningKind;setDictionaryImportLevel(level);try{const entries=await getJlptLearningEntries(kind,level);const result=await invoke<{created:number;alreadyPresent:number}>('add_dictionary_entries',{kind,entries});await loadLearning(kind);setShowAddEntryOptions(false);const label=learningTitles[kind].toLowerCase();setNotice(result.created?'Added '+result.created+' '+level+' '+label+' entries'+(result.alreadyPresent?' · '+result.alreadyPresent+' already in your library':''):'All '+result.alreadyPresent+' '+level+' '+label+' entries are already in your library.');}catch(error){setNotice('Could not add '+level+' '+learningTitles[kind].toLowerCase()+' entries: '+error);}finally{setDictionaryImportLevel('');}}
 async function exportLearningItems(){if(!learningKind)return;try{const path=await saveFileDialog({title:`Export ${learningTitles[learningKind]}`,defaultPath:`kotoba-${learningKind}.json`,filters:[{name:'JSON learning data',extensions:['json']}]});if(!path)return;const saved=await invoke<string>('export_learning_items',{kind:learningKind,filePath:path});setNotice(`${learningTitles[learningKind]} exported to ${saved}`);}catch(e){setNotice(`Could not export learning data: ${e}`);}}
 async function importLearningItems(){if(!learningKind)return;try{const path=await openFileDialog({title:`Import ${learningTitles[learningKind]}`,multiple:false,directory:false,filters:[{name:'JSON learning data',extensions:['json']}]});if(!path)return;const levelLabel=importJlptLevel==='all'?'all levels':importJlptLevel;if(!await confirmAction(`Import ${learningTitles[learningKind].toLowerCase()} from this file for ${levelLabel}? Entries without a matching JLPT level will be skipped.`))return;const count=await invoke<number>('import_learning_items',{kind:learningKind,filePath:path,jlptLevel:importJlptLevel});await loadLearning(learningKind);setNotice(`Imported ${count} ${learningTitles[learningKind].toLowerCase()} entries`);}catch(e){setNotice(`Could not import learning data: ${e}`);}}

 function editLearning(item?:LearningItem){setLearningId(item?.id||'');setLearningDraft(item?{...item.data,_learned:String(item.learned)}:{_learned:'false'});}
 async function saveLearning(){if(!learningKind)return;const data={...learningDraft};const learned=data._learned==='true';delete data._learned;try{await invoke('save_learning_item',{item:{id:learningId||uid(),kind:learningKind,data,learned}});await loadLearning(learningKind);editLearning();setNotice(`${learningTitles[learningKind]} entry saved`);}catch(e){setNotice(`Could not save entry: ${e}`);}}
 async function removeLearning(id:string){if(!learningKind)return;const item=learningItems.find(entry=>entry.id===id);const name=item?.data.word||item?.data.structure||item?.data.character||'this entry';if(!await confirmAction(`Delete “${name}” from your ${learningTitles[learningKind].toLowerCase()} list? Its FSRS schedule and review history will also be removed.`))return;try{await invoke('delete_learning_item',{id,kind:learningKind});await loadLearning(learningKind);if(id===learningId)editLearning();}catch(e){setNotice(`Could not delete entry: ${e}`);}}
 async function clearLearningCategory(){if(!learningKind)return;const count=learningItems.filter(item=>item.kind===learningKind).length;if(!count){setNotice(`There are no ${learningTitles[learningKind].toLowerCase()} entries to remove.`);return;}if(!await confirmAction(`Delete all ${count} ${learningTitles[learningKind].toLowerCase()} entries? This cannot be undone. Other learning categories will stay unchanged.`))return;try{const removed=await invoke<number>('delete_all_learning_items',{kind:learningKind});await loadLearning(learningKind);setReviewActive(false);setReviewIndex(0);editLearning();setNotice(`Removed ${removed} ${learningTitles[learningKind].toLowerCase()} entries`);}catch(e){setNotice(`Could not clear ${learningTitles[learningKind].toLowerCase()}: ${e}`);}}
 function dueLearningItems(kind:LearnKind){const now=Date.now();return learningItems.filter(item=>item.kind===kind&&(!item.schedule||item.schedule.version!=='FSRS-7'||Date.parse(item.schedule.card.dueAt)<=now)).sort((a,b)=>(a.schedule?Date.parse(a.schedule.card.dueAt):0)-(b.schedule?Date.parse(b.schedule.card.dueAt):0));}
 function startLearningReview(){if(!learningKind)return;const due=dueLearningItems(learningKind);if(!due.length){setReviewActive(false);setReviewQueue([]);setNotice('No cards are due right now. Add an entry or come back when a card is due.');return;}setReviewQueue(due.map(item=>item.id));setReviewIndex(0);setReviewAnswerShown(false);setReviewActive(true);}
 async function rateReviewCard(item:LearningItem,grade:typeof Rating.Again|typeof Rating.Hard|typeof Rating.Good|typeof Rating.Easy){
  if(reviewSaving)return;
  setReviewSaving(true);
  try{
   const scheduler=await getFsrsScheduler();
   const now=new Date();
   const card=(item.schedule?.version==='FSRS-7'
    ?{...item.schedule.card,dueAt:new Date(item.schedule.card.dueAt),lastReviewAt:item.schedule.card.lastReviewAt?new Date(item.schedule.card.lastReviewAt):null}
    :scheduler.newCard({now,cardId:item.id})) as unknown as FSRSCard;
   const result=scheduler.review({card:card as any,grade,now});
   const savedCard=JSON.parse(JSON.stringify(result.card)) as SavedFSRSCard;
   const schedule={version:'FSRS-7',card:savedCard};
   await invoke('review_learning_card',{id:item.id,kind:item.kind,schedule,revlog:result.revlog});
   setLearningItems(items=>items.map(entry=>entry.id===item.id?{...entry,schedule}:entry));
   setReviewAnswerShown(false);
   setReviewIndex(index=>index+1);
   const minutes=Math.max(1,Math.round((result.card.dueAt.getTime()-now.getTime())/60000));
   const next=minutes<60?'in '+minutes+' min':minutes<1440?'in '+Math.round(minutes/60)+' hr':'in '+Math.round(minutes/1440)+' days';
   setNotice('Review saved · next review '+next);
  }catch(e){setNotice('Could not save FSRS review: '+e);}
  finally{setReviewSaving(false);}
 }
 async function persistTutorOptions(mode=conversationMode,corrections=correctionIntensity){try{const saved={...character,id:character.id||uid()};const updated=characters.some(item=>item.id===saved.id)?characters.map(item=>item.id===saved.id?saved:item):[...characters,saved];await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:selectedModel,character:saved,characters:updated,active_character_id:saved.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,conversation_mode:mode,correction_intensity:corrections}});setCharacters(updated);setCharacter(saved);setActiveCharacterId(saved.id);}catch(e){setNotice(`Could not save tutor preferences: ${e}`);}}
 async function saveSettings(){await persistCharacter(character);setNotice('Settings saved');}
 async function exportDataBackup(){try{const path=await saveFileDialog({title:'Export Kotoba backup',defaultPath:'kotoba-backup.kotoba',filters:[{name:'Kotoba backup',extensions:['kotoba']}]});if(!path)return;const saved=await invoke<string>('export_data_backup',{filePath:path});setNotice(`Backup saved to ${saved}`);}catch(e){setNotice(`Could not create backup: ${e}`);}}
 async function restoreDataBackup(){try{const path=await openFileDialog({title:'Restore Kotoba backup',multiple:false,directory:false,filters:[{name:'Kotoba backup',extensions:['kotoba']}]});if(!path)return;if(!await confirmAction('Restore this backup? It will replace your current conversations, learning entries, and settings. A safety copy of the current database will be kept.'))return;const result=await invoke<string>('restore_data_backup',{filePath:path});const settings=await invoke<any>('load_settings');if(settings.api_key)setApiKey(settings.api_key);if(settings.ai_model)setAiModel(settings.ai_model);if(settings.tts_url)setTtsUrl(settings.tts_url);if(settings.selected_model)setSelectedModel(settings.selected_model);const library=hydrateCharacterLibrary(settings);setCharacters(library.characters);setActiveCharacterId(library.activeCharacterId);setCharacter(library.character);if(settings.show_token_usage!==undefined)setShowTokenUsage(Boolean(settings.show_token_usage));if(settings.auto_play!==undefined)setAutoPlay(settings.auto_play);if(settings.auto_send!==undefined)setAutoSend(settings.auto_send);if(settings.playback_speed!==undefined)setPlaybackSpeed(Number(settings.playback_speed));if(settings.generated_audio_speed!==undefined)setGeneratedAudioSpeed(Number(settings.generated_audio_speed));if(settings.ui_zoom!==undefined)setUiZoom(Number(settings.ui_zoom));if(settings.conversation_mode)setConversationMode(settings.conversation_mode);if(settings.correction_intensity)setCorrectionIntensity(settings.correction_intensity);await refreshChats();await Promise.all((['vocabulary','grammar','kanji'] as LearnKind[]).map(loadLearning));setNotice(result);}catch(e){setNotice(`Could not restore backup: ${e}`);}}
 async function persistCharacter(next:Character){
  const saved={...next,id:next.id||uid()};
  const updated=characters.some(item=>item.id===saved.id)?characters.map(item=>item.id===saved.id?saved:item):[...characters,saved];
  await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:selectedModel,character:saved,characters:updated,active_character_id:saved.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,generated_audio_speed:generatedAudioSpeed,ui_zoom:uiZoom,conversation_mode:conversationMode,correction_intensity:correctionIntensity,show_token_usage:showTokenUsage}});
  setCharacters(updated);setActiveCharacterId(saved.id);setCharacter(saved);
 }
 async function saveCharacter(){try{await persistCharacter(character);setNotice(`Saved ${character.name}`);}catch(e){setNotice(`Could not save character: ${e}`);}}
 async function duplicateCharacter(){
  const copy:Character={...character,id:uid(),name:`Copy of ${character.name}`.slice(0,80)};
  const savedCurrent={...character,id:character.id||uid()};
  const updated=[...characters.map(item=>item.id===savedCurrent.id?savedCurrent:item),copy];
  try{await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:selectedModel,character:copy,characters:updated,active_character_id:copy.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,conversation_mode:conversationMode,correction_intensity:correctionIntensity}});setCharacters(updated);setCharacter(copy);setActiveCharacterId(copy.id);setNotice(`Created a copy of ${savedCurrent.name}`);}catch(e){setNotice(`Could not duplicate character: ${e}`);}
 }
 async function deleteCharacter(){
  if(characters.length<=1){setNotice('Keep at least one saved character.');return;}
  if(!await confirmAction(`Delete ${character.name}? This cannot be undone.`))return;
  const updated=characters.filter(item=>item.id!==activeCharacterId),next=updated[0];
  try{
   await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:selectedModel,character:next,characters:updated,active_character_id:next.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,conversation_mode:conversationMode,correction_intensity:correctionIntensity}});
   setCharacters(updated);setCharacter(next);setActiveCharacterId(next.id);
   const oldReference=character.reference_audio_id;if(oldReference&&!updated.some(item=>item.reference_audio_id===oldReference))await invoke('delete_voice_reference',{id:oldReference}).catch(()=>{});
   setNotice('Character deleted');
  }catch(e){setNotice(`Could not delete character: ${e}`);}
 }
 async function exportCharacter(){try{const path=await saveFileDialog({title:'Export character configuration',defaultPath:`${character.name.replace(/[^a-zA-Z0-9_-]+/g,'-')}.json`,filters:[{name:'Kotoba character',extensions:['json']}]});if(!path)return;const saved=await invoke<string>('export_character',{character,filePath:path});setNotice(`Character exported to ${saved}`);}catch(e){setNotice(`Could not export character: ${e}`);}}
 async function importCharacterFile(){try{const path=await openFileDialog({title:'Import character configuration',multiple:false,directory:false,filters:[{name:'Kotoba character',extensions:['json']}]});if(!path||Array.isArray(path))return;const imported=await invoke<Character>('import_character',{filePath:path});const next:Character={...initialCharacter,...imported,id:uid(),reference_audio_id:undefined,reference_audio_name:undefined,reference_audio_text:undefined};const updated=[...characters,next];await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:selectedModel,character:next,characters:updated,active_character_id:next.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,conversation_mode:conversationMode,correction_intensity:correctionIntensity}});setCharacters(updated);setCharacter(next);setActiveCharacterId(next.id);setNotice(`Imported ${next.name}`);}catch(e){setNotice(`Could not import character: ${e}`);}}
 async function createCharacter(){
  const savedCurrent={...character,id:character.id||uid()};
  const currentList=characters.some(item=>item.id===savedCurrent.id)?characters.map(item=>item.id===savedCurrent.id?savedCurrent:item):[...characters,savedCurrent];
  const next:Character={...initialCharacter,id:uid(),name:`Character ${currentList.length+1}`,target_language:character.target_language,native_language:character.native_language,learner_level:character.learner_level};
  const updated=[...currentList,next];
  try{
   await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:selectedModel,character:next,characters:updated,active_character_id:next.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,conversation_mode:conversationMode,correction_intensity:correctionIntensity}});
   setCharacters(updated);setActiveCharacterId(next.id);setCharacter(next);setNotice('Current character saved. New character created.');
  }catch(e){setNotice(`Could not create character: ${e}`);}
 }
 async function switchCharacter(id:string){
  const target=characters.find(item=>item.id===id);if(!target||id===activeCharacterId)return;
  const savedCurrent=characters.find(item=>item.id===activeCharacterId);
  if(savedCurrent&&JSON.stringify(savedCurrent)!==JSON.stringify(character)&&!await confirmAction('Discard unsaved changes to the current character and switch?'))return;
  try{
   await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:selectedModel,character:target,characters,active_character_id:target.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,conversation_mode:conversationMode,correction_intensity:correctionIntensity}});
   setCharacter(target);setActiveCharacterId(target.id);setNotice(`Switched to ${target.name}`);
  }catch(e){setNotice(`Could not switch character: ${e}`);}
 }
 async function importCharacterAvatar(){
  try{
   const sourcePath=await openFileDialog({title:'Choose a character profile picture',multiple:false,directory:false,filters:[{name:'Image files',extensions:['png','jpg','jpeg','gif','webp']}]});
   if(!sourcePath||Array.isArray(sourcePath))return;
   const source=await invoke<string>('read_character_avatar',{sourcePath});
   setAvatarCropX(50);setAvatarCropY(50);setAvatarCropZoom(1);setAvatarCropDimensions({width:0,height:0});setAvatarCropSource(source);
  }catch(e){setNotice(`Could not load character picture: ${e}`);}
 }
 function applyAvatarCrop(){
  const image=avatarCropImage.current;if(!image||!image.naturalWidth||!image.naturalHeight)return;
  const frame=260,scale=Math.max(frame/image.naturalWidth,frame/image.naturalHeight)*avatarCropZoom;
  const sourceSize=frame/scale,maxX=Math.max(0,image.naturalWidth-sourceSize),maxY=Math.max(0,image.naturalHeight-sourceSize);
  const sourceX=maxX*avatarCropX/100,sourceY=maxY*avatarCropY/100;
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=512;
  const context=canvas.getContext('2d');if(!context){setNotice('Could not prepare the profile picture crop.');return;}
  context.drawImage(image,sourceX,sourceY,sourceSize,sourceSize,0,0,512,512);
  const next={...character,avatar_data_url:canvas.toDataURL('image/jpeg',0.92)};
  setCharacter(next);setAvatarCropSource('');setNotice('Profile picture cropped. Save character to keep it.');
 }
 async function removeCharacterAvatar(){if(!character.avatar_data_url||!await confirmAction(`Remove the profile picture for ${character.name}?`))return;const next={...character,avatar_data_url:undefined};setCharacter(next);try{await persistCharacter(next);setNotice(`Character profile picture removed`);}catch(e){setNotice(`Could not remove profile picture: ${e}`);}}
 async function importReferenceAudio(){
  try{
   const sourcePath=await openFileDialog({title:'Choose a Voice reference audio',multiple:false,directory:false,filters:[{name:'Audio files',extensions:['wav','flac','ogg']}]});
   if(!sourcePath||Array.isArray(sourcePath))return;
   const reference=await invoke<{id:string;name:string}>('import_voice_reference',{sourcePath});
   const next={...character,voice_profile:'Reference audio',reference_audio_id:reference.id,reference_audio_name:reference.name,reference_audio_text:''};
   setCharacter(next);await persistCharacter(next);setNotice('Reference voice saved for this character');
  }catch(e){setNotice(`Could not import reference audio: ${e}`);}
 }
 async function removeReferenceAudio(){
  const id=character.reference_audio_id;if(!id)return;
  if(!await confirmAction('Remove this reference audio from Kotoba?'))return;
  try{const next={...character,voice_profile:'Default',reference_audio_id:undefined,reference_audio_name:undefined,reference_audio_text:undefined};await persistCharacter(next);setCharacter(next);await invoke('delete_voice_reference',{id});setNotice('Reference voice removed');}
  catch(e){setNotice(`Could not remove reference audio: ${e}`);}
 }
 async function selectModel(id:string){if(workerBusy){setNotice('Pause or finish worker setup before switching models.');return;}setSelectedModel(id);try{const saved={...character,id:character.id||uid()};const updated=characters.some(item=>item.id===saved.id)?characters.map(item=>item.id===saved.id?saved:item):[...characters,saved];await invoke('save_settings',{settings:{api_key:apiKey,ai_model:aiModel,tts_url:ttsUrl,selected_model:id,character:saved,characters:updated,active_character_id:saved.id,auto_play:autoPlay,auto_send:autoSend,playback_speed:playbackSpeed,conversation_mode:conversationMode,correction_intensity:correctionIntensity}});setCharacters(updated);setCharacter(saved);setActiveCharacterId(saved.id);}catch(e){setNotice(`Could not save selected voice: ${e}`);}}
 function preparePlayback(){
  if(playbackElement.current)return;
  const wav=new Uint8Array(44+3200);const view=new DataView(wav.buffer);
  const label=(offset:number,value:string)=>{for(let i=0;i<value.length;i++)wav[offset+i]=value.charCodeAt(i);};
  label(0,'RIFF');view.setUint32(4,wav.length-8,true);label(8,'WAVE');label(12,'fmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  label(36,'data');view.setUint32(40,3200,true);
  const element=new Audio();const silent=URL.createObjectURL(new Blob([wav],{type:'audio/wav'}));
  element.src=silent;playbackElement.current=element;
  void routeAudio(element).catch(()=>setNotice('Speaker unavailable. Check Audio devices in Settings.'));
  // Start playback during the user's gesture so WebKitGTK can reuse this element
  // after the asynchronous tutor and speech requests finish.
  void element.play().then(()=>{if(element.src===silent)element.pause();}).catch(()=>{}).finally(()=>URL.revokeObjectURL(silent));
 }
 async function send(text=draft){
  if(autoPlay)preparePlayback();
  const content=text.trim(); if(!content||busy)return;
  const next=[...messages,{id:uid(),role:'user' as const,content}],assistantId=uid(); setMessages(next);setDraft('');setBusy(true);
  try{
   await persistChat(chatId,content.slice(0,48),next);
   const channel=new Channel<{content:string}>();channel.onmessage=event=>{setMessages(current=>{const found=current.some(message=>message.id===assistantId);return found?current.map(message=>message.id===assistantId?{...message,content:message.content+event.content}:message):[...current,{id:assistantId,role:'assistant',content:event.content}];});};
   const res=await invoke<{target:string;translation:string;note:string;usage:{promptTokens:number;completionTokens:number;totalTokens:number;model:string}}>('chat',{request:{history:next.map(m=>({role:m.role,content:m.content})),languageCode:lang,learnerLevel:level,responseLength:length,conversationMode,correctionIntensity,character,apiKey,aiModel},onEvent:channel});
   const answer:Msg={id:assistantId,role:'assistant',content:res.target,translation:res.translation,note:res.note,usage:res.usage};setMessages(v=>v.some(message=>message.id===assistantId)?v.map(message=>message.id===assistantId?answer:message):[...v,answer]);
   if(autoPlay&&profile===liveProfile.current) void play(answer);
   await persistChat(chatId,content.slice(0,48),[...next,answer]);await refreshChats();
  }catch(e){setMessages(current=>current.filter(message=>message.id!==assistantId));setNotice(String(e));refreshChats();}finally{setBusy(false);}
 }
 async function correctMessage(message:Msg){
  if(correctingId)return;setCorrectingId(message.id);const requestChatId=chatId;
  try{
   const correction=await invoke<Correction>('correct_message',{request:{text:message.content,languageCode:lang,learnerLevel:level,character,apiKey,aiModel}});
   const next=messages.map(item=>item.id===message.id?{...item,correction}:item);setMessages(next);
   const title=next.find(item=>item.role==='user')?.content.slice(0,48)||'Conversation';
   await persistChat(requestChatId,title,next);await refreshChats();
  }catch(e){setNotice(`Could not correct message: ${e}`);}finally{setCorrectingId('');}
 }
 async function ensureVoiceWorker(engine:string){
  const pending=workerStarts.current.get(engine);if(pending)return pending;
  const task=(async()=>{
   try{await invoke('worker_health',{engine});return;}catch{}
   await invoke('start_worker',{engine});
   // Another start request may already own the process while it is still loading.
   for(let attempt=0;attempt<5;attempt++){
    try{await invoke('worker_health',{engine});return;}catch{}
    await new Promise(resolve=>setTimeout(resolve,1000));
   }
   throw new Error('The voice worker did not become ready. Check Voice Studio for its log.');
  })();
  workerStarts.current.set(engine,task);
  try{await task;}finally{if(workerStarts.current.get(engine)===task)workerStarts.current.delete(engine);}
 }
 async function play(m:Msg,regenerate=false){
  if(!m.content.trim()){setNotice('There is no tutor text to generate.');return;}
  if((selectedModel==='qwen3-tts-1.7b-base'||selectedModel==='chatterbox-multilingual')&&(!character.reference_audio_id||!character.reference_audio_text?.trim())){
   setNotice('Voice cloning needs reference audio and its exact transcript. Add both in Characters and save the character.');return;
  }
  if(!playbackElement.current)preparePlayback();
  const supportsReference=selectedModel==='chatterbox-multilingual'||selectedModel==='qwen3-tts-1.7b-base';
  const key=JSON.stringify([profile,m.id,m.content]);const current=audioRef.current;
  setVoiceError('');
  if(!regenerate&&current&&activeKey.current===key){if(current.paused){try{await current.play();}catch(e){setNotice(`Audio playback: ${e}`);}}else current.pause();return;}
  const requestId=++playbackRequest.current;
  if(current){flushAudioListeningSegment();current.onplay=null;current.onpause=null;current.onended=null;current.ontimeupdate=null;current.onerror=null;current.onloadedmetadata=null;current.pause();}
  activeKey.current='';activeAudioBlob.current=null;setVoiceStage('Waiting for worker…');
  audioRef.current=null;setActiveAudioId('');setAudioPlaying(false);setAudioCurrent(0);setAudioLoadingId(m.id);
  try{
   let source=regenerate?undefined:audioCache.current.get(key);
   if(!source){
    const previous=voiceQueue.current;
    let release!:()=>void;
    voiceQueue.current=new Promise<void>(done=>{release=done;});
    await previous;
    try{
    if(requestId!==playbackRequest.current)return;
    setVoiceStage('Checking worker…');
    await ensureVoiceWorker(selectedModel);
    if(requestId!==playbackRequest.current)return;
    const synthesizeAudio=()=>invoke<string>('synthesize',{request:{text:m.content,languageCode:lang,engine:selectedModel,workerUrl:ttsUrl,voiceSpeaker:character.voice_speaker||'Ono_Anna',...(supportsReference&&character.reference_audio_id?{referenceAudioId:character.reference_audio_id,referenceAudioText:character.reference_audio_text||''}:{}),...(['qwen3-tts-0.6b-custom','qwen3-tts-1.7b-custom','qwen3-tts-1.7b-design'].includes(selectedModel)?{voiceDescription:character.voice_description||''}:{})}});
    setVoiceStage('Generating speech…');
    const encoded=await synthesizeAudio();
    if(requestId!==playbackRequest.current)return;
    const binary=window.atob(encoded);const bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    if(bytes.length<=44||binary.slice(0,4)!=='RIFF'||binary.slice(8,12)!=='WAVE')throw new Error('Worker returned an invalid or empty WAV.');
    const generatedBlob=new Blob([bytes.buffer],{type:'audio/wav'});
    source=URL.createObjectURL(generatedBlob);audioBlobCache.current.set(source,generatedBlob);
    const old=audioCache.current.get(key);if(old){audioBlobCache.current.delete(old);URL.revokeObjectURL(old);}audioCache.current.set(key,source);
    while(audioCache.current.size>3){const candidate=[...audioCache.current.entries()].find(([,url])=>url!==source);if(!candidate)break;audioCache.current.delete(candidate[0]);audioBlobCache.current.delete(candidate[1]);URL.revokeObjectURL(candidate[1]);}
    }finally{release();}
   }
   if(requestId!==playbackRequest.current||!source)return;
   setAudioLoadingId('');activeKey.current=key;
   activeAudioBlob.current=audioBlobCache.current.get(source)??null;
   const audio=playbackElement.current!;audio.src=source;audio.volume=audioVolume;audio.playbackRate=generatedAudioSpeed*(selectedModel==='chatterbox-multilingual'?playbackSpeed:1);audio.preservesPitch=true;audioRef.current=audio;setActiveAudioId(m.id);setAudioDuration(0);
   audio.onloadedmetadata=()=>setAudioDuration(Number.isFinite(audio.duration)?audio.duration:0);
   audio.ontimeupdate=()=>setAudioCurrent(audio.currentTime);
   audio.onplay=()=>{setVoiceError('');audioSegmentStartedAt.current=Date.now();setAudioPlaying(true);};audio.onpause=()=>{flushAudioListeningSegment();setAudioPlaying(false);};
   audio.onended=()=>{flushAudioListeningSegment();audio.currentTime=0;setAudioCurrent(0);setAudioPlaying(false);};
   let attempt=0;
   const startPlayback=()=>{
    const id=++attempt;
    const valid=()=>requestId===playbackRequest.current&&id===attempt;
    const failed=(error:unknown)=>{
     if(!valid())return;
     flushAudioListeningSegment();setAudioPlaying(false);
     const detail='Voice generated. Press Play to retry playback or save the WAV. '+String(error);
     setVoiceError(detail);setNotice(detail);
    };
    const timeout=window.setTimeout(()=>fallback('Playback did not start.'),10000);
    function fallback(error:unknown){
     window.clearTimeout(timeout);
     if(!valid())return;
     const blob=activeAudioBlob.current;
     if(!/Linux/i.test(navigator.userAgent)||!blob||id!==1||(error instanceof DOMException&&error.name==='NotAllowedError')){failed(error);return;}
     attempt++;
     audio.onerror=null;audio.pause();
     void blobToBase64(blob).then(base64=>{
      if(requestId!==playbackRequest.current)return;
      audio.src='data:audio/wav;base64,'+base64;startPlayback();
     }).catch(e=>{if(requestId===playbackRequest.current)setVoiceError(String(e));});
    }
    audio.onerror=()=>fallback(audio.error?.message||'Media decoding failed.');
    void audio.play().then(()=>window.clearTimeout(timeout),fallback);
   };
   startPlayback();
  }catch(e){if(requestId===playbackRequest.current){setAudioPlaying(false);setVoiceError(`Voice generation failed: ${e}`);setWorkerStatus(`Voice generation failed: ${e}`);setNotice(`TTS: ${e}`);}}finally{if(requestId===playbackRequest.current)setAudioLoadingId('');}
 }
 function stopAudio(){const audio=audioRef.current;if(audio){audio.pause();audio.currentTime=0;}setAudioCurrent(0);setAudioPlaying(false);}
 async function downloadAudio(){
  const blob=activeAudioBlob.current;if(!blob){setNotice('Generate or play a voice before downloading it.');return;}
  try{
   const path=await saveFileDialog({title:'Save generated audio',defaultPath:'kotoba-generated-voice.wav',filters:[{name:'WAV audio',extensions:['wav']}]});
   if(!path)return;
   const audioBase64=await blobToBase64(blob);
   const savedPath=await invoke<string>('save_audio_file',{audioBase64,filePath:path});
   setNotice(`Audio saved to ${savedPath}`);
  }catch(e){setNotice(`Could not save audio: ${e}`);}
 }
 function replayAudio(){const audio=audioRef.current;if(audio){audio.currentTime=0;setAudioCurrent(0);audio.play().catch(e=>setNotice(`Audio playback: ${e}`));}}
 function seekAudio(value:number){const audio=audioRef.current;if(audio&&Number.isFinite(value)){audio.currentTime=value;setAudioCurrent(value);}}
 function changeAudioVolume(value:number){const volume=Math.min(1,Math.max(0,value));setAudioVolume(volume);if(audioRef.current)audioRef.current.volume=volume;}
 function formatAudioTime(value:number){if(!Number.isFinite(value)||value<0)return '0:00';return `${Math.floor(value/60)}:${String(Math.floor(value%60)).padStart(2,'0')}`;}
 async function startMic(){
  if(autoPlay)preparePlayback();
  let activeStream:MediaStream|undefined;
  try{
   if(recording){recorder.current?.stop();setRecording(false);return;}
   if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw new Error('Microphone recording is unavailable in this WebView.');
   const stream=activeStream=await navigator.mediaDevices.getUserMedia(microphoneConstraints());
   const preferred=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(type=>MediaRecorder.isTypeSupported(type));
   const r=preferred?new MediaRecorder(stream,{mimeType:preferred}):new MediaRecorder(stream);recorder.current=r;chunks.current=[];cancelRecordingRef.current=false;setRecordingSeconds(0);
   r.ondataavailable=e=>{if(e.data.size)chunks.current.push(e.data);};
   r.onstop=async()=>{const started=recordingStartedAt.current;recordingStartedAt.current=null;if(started!==null)void recordActivityTime('speaking',(Date.now()-started)/1000);stream.getTracks().forEach(t=>t.stop());if(recordingTimer.current)clearInterval(recordingTimer.current);recordingTimer.current=null;setRecording(false);if(cancelRecordingRef.current){chunks.current=[];setNotice('Recording cancelled');return;}try{const blob=new Blob(chunks.current,{type:r.mimeType||'audio/webm'});if(!blob.size)throw new Error('No audio was captured. Check the selected microphone.');const b64=await blobToBase64(blob);const text=await invoke<string>('transcribe',{audioBase64:b64,mimeType:blob.type,languageCode:speechLanguage,apiKey});if(autoSend)send(text);else setDraft(v=>v?`${v} ${text}`:text);}catch(e){setNotice(`Transcription: ${e}`);}};
   r.start();recordingStartedAt.current=Date.now();setRecording(true);recordingTimer.current=setInterval(()=>setRecordingSeconds(v=>v+1),1000);
  }catch(e){activeStream?.getTracks().forEach(t=>t.stop());const err=e as DOMException;const detail=err.name==='OverconstrainedError'?'Selected microphone unavailable. Choose System default in Settings.':err.name==='NotAllowedError'?(/Linux/i.test(navigator.userAgent)?'Kotoba or the Linux desktop denied microphone access. Allow microphone access for Kotoba in KDE system permissions, and check that PipeWire is running, then restart Kotoba.':'Permission denied. Check Windows microphone privacy settings and allow desktop apps to access the microphone.'):err.message||String(e);setNotice(`Microphone: ${detail}`);}
 }
 function cancelRecording(){cancelRecordingRef.current=true;recorder.current?.stop();setRecording(false);}
 function blobToBase64(blob:Blob){return new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=reject;r.readAsDataURL(blob);});}
 async function installModel(m:TtsModel){const channel=new Channel<ModelDownloadProgress>();channel.onmessage=progress=>setDownloadProgress(current=>({...current,[m.id]:progress}));setDownloadProgress(current=>({...current,[m.id]:{modelId:m.id,downloadedBytes:0,totalBytes:0,percent:0,status:'starting'}}));setNotice(`Downloading ${m.name}…`);try{await invoke('download_tts_model',{modelId:m.id,repo:m.repo,onProgress:channel});setModels(v=>v.map(x=>x.id===m.id?{...x,installed:true}:x));setNotice(`${m.name} downloaded and checksum-verified. Install its worker runtime to enable inference.`);}catch(e){setDownloadProgress(current=>({...current,[m.id]:{...(current[m.id]||{modelId:m.id,downloadedBytes:0,totalBytes:0,percent:0}),status:'error'}}));setNotice(String(e));}}
 async function cancelModelDownload(m:TtsModel){try{await invoke('cancel_model_download',{modelId:m.id});setNotice(`Cancelling ${m.name}. Partial files will be kept so retry can resume.`);}catch(e){setNotice(`Could not cancel download: ${e}`);}}
 async function deletePartialModelDownload(m:TtsModel){if(!await confirmAction(`Delete the incomplete local files for ${m.name}? A future download will need to fetch them again.`))return;try{await invoke('delete_partial_model_download',{modelId:m.id});setDownloadProgress(current=>({...current,[m.id]:{...(current[m.id]||{modelId:m.id,downloadedBytes:0,totalBytes:0,percent:0}),downloadedBytes:0,percent:0,status:'removed'}}));setNotice(`Partial files for ${m.name} deleted.`);}catch(e){setNotice(`Could not delete partial model files: ${e}`);}}
 async function removeModel(m:TtsModel){if(!await confirmAction(`Remove the app-local files for ${m.name}? Hugging Face may retain a shared cache copy.`))return;try{await invoke('remove_tts_model',{modelId:m.id});setModels(v=>v.map(x=>x.id===m.id?{...x,installed:false}:x));if(selectedModel===m.id)selectModel('chatterbox-multilingual');setNotice(`${m.name} local files removed; Hugging Face cache may retain weights.`);}catch(e){setNotice(`Could not remove model: ${e}`);}}
 async function startWorker(engine=selectedModel){try{const message=await invoke<string>('start_worker',{engine});setWorkerRunning(true);setWorkerStatus(message);}catch(e){setWorkerRunning(false);setWorkerStatus(String(e));}}
 async function installWorker(){
  const engine=selectedModel;installEngine.current=engine;setWorkerBusy(true);
  setWorkerStatus('Preparing the worker. Completed packages will be reused if setup was interrupted.');
  try{
   await invoke('stop_worker',{engine}).catch(()=>{});setWorkerRunning(false);
   setWorkerInstalling(true);
   const message=await invoke<string>('install_worker',{engine});
   setWorkerInstalling(false);setWorkerPartial(false);setWorkerInstalled(true);
   setWorkerStatus(message||'Worker environment installed.');await startWorker(engine);
  }catch(e){
   const detail=String(e);
   setWorkerStatus(detail.includes('paused')?'Installation paused. Resume to continue using the existing environment.':detail);
   try{setWorkerPartial(await invoke<boolean>('worker_install_partial',{engine}));}catch{}
  }finally{setWorkerInstalling(false);setWorkerBusy(false);installEngine.current='';}
 }
 async function pauseWorkerInstall(){
  const engine=installEngine.current;if(!engine)return;
  try{await invoke('pause_worker_install',{engine});setWorkerStatus('Pausing installation…');}
  catch(e){setWorkerStatus(String(e));}
 }
 async function stopWorker(){
  if(audioLoadingId){++playbackRequest.current;setAudioLoadingId('');}
  try{const message=await invoke<string>('stop_worker',{engine:selectedModel});setWorkerRunning(false);setWorkerStatus(message);}catch(e){setWorkerStatus(String(e));setNotice(String(e));}}
 async function checkWorker(){try{const status=await invoke<any>('worker_health',{engine:selectedModel});setWorkerRunning(true);const device=status.device==='cpu'?'CPU mode (slower)':status.device||'device ready';const memory=status.gpu_memory?` · VRAM ${fileSizeLabel(status.gpu_memory.allocated_bytes)} / ${fileSizeLabel(status.gpu_memory.total_bytes)}`:'';const loading=status.loading_model?` · Loading ${status.loading_model}`:'';const error=status.last_load_error?` · Load error: ${status.last_load_error}`:'';setWorkerStatus(`Worker ready${status.model_loaded?' · model loaded':''}${loading} · ${device}${memory}${error}`);}catch(e){setWorkerRunning(false);setWorkerStatus(String(e));}}
 async function previewVoice(){const message:Msg={id:'voice-studio-preview',role:'assistant',content:voicePreviewText.trim()};if(!message.content){setNotice('Enter preview text first.');return;}await play(message,true);}
 async function newChat(){setChatId(uid());setMessages([]);setDraft('');setPage('chat');setNotice('New conversation');}
 const levels=lang==='ja'?['N5','N4','N3','N2','N1']:['A1','A2','B1','B2','C1','C2'];
 const filteredChats=chats.filter(c=>[c.title||'Untitled conversation',c.language,c.level,c.updated_at].join(' ').toLowerCase().includes(historySearch.trim().toLowerCase()));
 const currentLearningItems=useMemo(()=>filterEntries(learningItems.filter(item=>item.kind===learningKind),learningSearch,filters),[learningItems,learningKind,learningSearch,filters]);
 const visibleLearningItems=currentLearningItems.slice(0,learningListLimit);
 return <div className="shell">
  <aside className="sidebar">
   <div className="brand"><div className="brandIcon"><AudioLines size={20}/></div><div><b>Kotoba</b><small>VOICE LANGUAGE TUTOR</small></div></div>
   <button className="newChat" onClick={newChat}><Plus size={16}/> New conversation</button>
   <div className="navLabel">WORKSPACE</div>
   <button className={page==='chat'?'nav active':'nav'} onClick={()=>setPage('chat')}><MessageSquare size={17}/> Conversation</button>
   <button className={page==='voices'?'nav active':'nav'} onClick={()=>setPage('voices')}><AudioLines size={17}/> Voice studio <span className="count">{models.filter(m=>m.installed).length}</span></button>
   <button className={page==='characters'?'nav active':'nav'} onClick={()=>setPage('characters')}><Bot size={17}/> Characters</button>
   <button className={page==='history'?'nav active':'nav'} onClick={()=>{setPage('history');refreshChats();}}><MessageSquare size={17}/> History <span className="count">{chats.length}</span></button>
   <button className={page==='vocabulary'?'nav active':'nav'} onClick={()=>{if(page!=='vocabulary'){editLearning();setReviewActive(false);setShowAddEntryOptions(false);setLearningSearch('');setFilters(defaults);}setPage('vocabulary');loadLearning('vocabulary');}}><Languages size={17}/> Vocabulary</button>
   <button className={page==='grammar'?'nav active':'nav'} onClick={()=>{if(page!=='grammar'){editLearning();setReviewActive(false);setShowAddEntryOptions(false);setLearningSearch('');setFilters(defaults);}setPage('grammar');loadLearning('grammar');}}><Sparkles size={17}/> Grammar</button>
   <button className={page==='kanji'?'nav active':'nav'} onClick={()=>{if(page!=='kanji'){editLearning();setReviewActive(false);setShowAddEntryOptions(false);setLearningSearch('');setFilters(defaults);}setPage('kanji');loadLearning('kanji');}}><MessageSquare size={17}/> Kanji</button>
   <button className={page==='dictionary'?'nav active':'nav'} onClick={()=>setPage('dictionary')}><BookOpenText size={17}/> JLPT Dictionary</button>
   <button className={page==='progress'?'nav active':'nav'} onClick={async()=>{setPage('progress');await Promise.all([loadLearning('vocabulary'),loadLearning('grammar'),loadLearning('kanji'),invoke<StudyProgress>('get_study_progress',{today:localDay()}).then(setStudyProgress).catch(e=>setNotice(`Study progress: ${e}`))]);}}><SlidersHorizontal size={17}/> Study progress</button>
   <div className="navLabel second">PREFERENCES</div>
   <button className={page==='settings'?'nav active':'nav'} onClick={()=>setPage('settings')}><Settings size={17}/> Settings</button>
   <div className="sidebarBottom"><div className="avatar">I</div><div><b>Local workspace</b><small>Private on this device</small></div></div>
  </aside>
  <main className="main">
   <header className="topbar"><div><span className="crumb">Workspace</span><span className="slash">/</span><b>{page==='chat'?'Conversation':page==='voices'?'Voice studio':page==='characters'?'Characters':page==='history'?'History':page==='dictionary'?'JLPT Dictionary':learningKind?learningTitles[learningKind]:page==='progress'?'Study progress':'Settings'}</b></div><div className="topRight"><span className="statusDot"/> Local TTS <span className="pill">{selected?.family||'Chatterbox'}</span></div></header>
   {page==='chat'&&<section className="chatPage">
    <div className="chatHead"><div><div className="eyebrow">YOUR LANGUAGE PARTNER</div><h1>Practice with {character.name}<span className="spark"> ✦</span></h1><p>Speak naturally. Learn at your own pace.</p></div><button className="iconBtn" title="Edit tutor character" aria-label="Edit tutor character" onClick={()=>setPage('characters')}><SlidersHorizontal size={18}/></button></div>
    <div className="controls">
     <label className="controlField"><span><Languages size={14}/> Language</span><Dropdown ariaLabel="Conversation language" value={lang} options={languages.map(([value,label])=>({value,label}))} onChange={value=>{setLang(value);setLevel(value==='ja'?'N3':'B1')}}/></label>
     <label className="controlField"><span>Level</span><Dropdown ariaLabel="Learner level" value={level} options={levels.map(value=>({value,label:value}))} onChange={setLevel}/></label>
     <label className="controlField"><span>Reply style</span><Dropdown ariaLabel="Reply length" value={length} options={[{value:'short',label:'Short'},{value:'normal',label:'Normal'},{value:'detailed',label:'Detailed'}]} onChange={setLength}/></label>
      <label className="controlField"><span>Practice</span><Dropdown ariaLabel="Practice mode" value={conversationMode} options={practiceModes.map(([value,label])=>({value,label}))} onChange={value=>{setConversationMode(value);void persistTutorOptions(value,correctionIntensity);}}/></label>
      <label className="controlField"><span>Corrections</span><Dropdown ariaLabel="Correction intensity" value={correctionIntensity} options={correctionLevels.map(([value,label])=>({value,label}))} onChange={value=>{setCorrectionIntensity(value);void persistTutorOptions(conversationMode,value);}}/></label>
     <label className="controlField"><span><Mic size={14}/> Speech</span><Dropdown ariaLabel="Speech recognition language" value={speechLanguage} options={[{value:'auto',label:'Auto detect'},{value:'ja',label:'Japanese'},{value:'en',label:'English'}]} onChange={setSpeechLanguage}/></label>
     <button className={showNative?'toggle on':'toggle'} onClick={()=>setShowNative(v=>!v)}><span/> Translation</button>
    </div>
    <div className="conversation">
     {messages.length===0?<div className="welcome"><Twilight/><h2>こんにちは！ Ready to practice?</h2><p>Start speaking or type a message. {character.name} will reply in {character.target_language}.</p><div className="suggestions">{['今日は何をしましたか？','週末の予定について話しましょう。','最近見た映画は何ですか？'].map(s=><button key={s} onClick={()=>send(s)}>{s}<span>↗</span></button>)}</div></div>:
       messages.map(m=><div className={`message ${m.role}`} key={m.id}><div className="msgAvatar">{m.role==='assistant'?(character.avatar_data_url?<img src={character.avatar_data_url} alt=""/>:<Bot size={17}/>): 'I'}</div><div className="msgBody"><div className="msgMeta">{m.role==='assistant'?character.name:'You'} <span>{m.role==='assistant'?'TUTOR':'YOU'}</span></div><div className="bubble">{m.content||'Thinking…'}</div>{m.role==='assistant'&&showTokenUsage&&m.usage&&<div className="tokenUsage">{m.usage.model} · {m.usage.totalTokens.toLocaleString()} tokens ({m.usage.promptTokens.toLocaleString()} in / {m.usage.completionTokens.toLocaleString()} out)</div>}{m.role==='user'&&<div className="msgActions"><button disabled={correctingId!==''} onClick={()=>void correctMessage(m)}><WandSparkles size={13}/>{correctingId===m.id?'Checking…':'Correct'}</button></div>}{m.correction&&<div className="correctionBox"><b>{m.correction.wasCorrect?'Already correct':'Correction'}</b><p><strong>Corrected:</strong> {m.correction.corrected}</p>{m.correction.natural&&<p><strong>Natural:</strong> {m.correction.natural}</p>}{m.correction.explanation&&<p><strong>Why:</strong> {m.correction.explanation}</p>}{m.correction.grammar&&<p><strong>Grammar:</strong> {m.correction.grammar}</p>}{m.correction.example&&<p><strong>Example:</strong> {m.correction.example}</p>}</div>}{m.role==='assistant'&&<div className="msgActions"><button disabled={audioLoadingId===m.id} onClick={()=>play(m)}>{audioLoadingId===m.id?<AudioLines size={13}/>:activeAudioId===m.id&&audioPlaying?<Pause size={13}/>:<Play size={13}/>} {audioLoadingId===m.id?voiceStage:activeAudioId===m.id&&audioPlaying?'Pause voice':activeAudioId===m.id?'Resume voice':'Play voice'}</button><button disabled={audioLoadingId===m.id} onClick={()=>play(m,true)}><WandSparkles size={13}/> Regenerate voice</button>{audioLoadingId===m.id&&/^http:\/\/127\.0\.0\.1:1749[45]\/?$/.test(ttsUrl)&&<button onClick={()=>void stopWorker()}><X size={14}/> Stop worker</button>}{m.content&&<StudyLink onPick={(kind,selection)=>studyReply(m,kind,selection)}/>}</div>}{m.role==='assistant'&&showNative&&(m.translation||m.native)&&<div className="native"><b>{character.native_language.toUpperCase()} · Translation</b><p>{m.translation||m.native}</p></div>}{m.role==='assistant'&&showNative&&m.note&&<div className="native learningNote"><b>Learning note</b><p>{m.note}</p></div>}</div></div>)}
      {busy&&<div className="message assistant"><div className="msgAvatar">{character.avatar_data_url?<img src={character.avatar_data_url} alt=""/>:<Bot size={17}/>}</div><div className="typing"><i/><i/><i/> {character.name} is thinking</div></div>}<div ref={bottom}/>
     </div>
      {voiceError&&<small role="alert" style={{overflowWrap:'anywhere',maxHeight:90,overflowY:'auto'}}>{voiceError}</small>}
      {activeAudioId&&<div className="audioDock"><div className="audioDockInfo"><b>Voice playback</b><span>{audioLoadingId===activeAudioId?'Generating audio…':audioPlaying?'Playing':formatAudioTime(audioCurrent)+' / '+formatAudioTime(audioDuration)}</span></div><div className="audioDockControls"><button className="audioControl" aria-label={audioPlaying?'Pause audio':'Play audio'} onClick={()=>{const audio=audioRef.current;if(!audio)return;if(audio.paused){audio.play().catch(e=>setNotice(`Audio playback: ${e}`));}else audio.pause();}} disabled={audioLoadingId===activeAudioId}>{audioPlaying?<Pause size={15}/>:<Play size={15}/>}</button><button className="audioControl" aria-label="Replay audio" onClick={replayAudio}><RotateCcw size={14}/></button><button className="audioControl" aria-label="Stop audio" onClick={stopAudio}><span className="stopSquare"/></button><input className="audioSeek" aria-label="Playback position" type="range" min={0} max={audioDuration||0} step={0.1} value={Math.min(audioCurrent,audioDuration||0)} onChange={e=>seekAudio(Number(e.target.value))} disabled={!audioDuration}/><span className="audioTime">{formatAudioTime(audioCurrent)} / {formatAudioTime(audioDuration)}</span><Volume2 size={15}/><input className="audioVolume" aria-label="Volume" type="range" min={0} max={1} step={0.01} value={audioVolume} onChange={e=>changeAudioVolume(Number(e.target.value))}/><button className="audioControl" aria-label="Download WAV audio" title="Download WAV" onClick={()=>void downloadAudio()} disabled={audioLoadingId===activeAudioId}><Download size={14}/></button></div></div>}
    <div className="composerWrap"><div className="composer"><textarea value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send();}}} placeholder={`Write in ${character.target_language}…`} rows={2}/><div className="composerFoot"><div><button className={recording?'mic recording':'mic'} onClick={startMic}>{recording?<MicOff size={17}/>:<Mic size={17}/>} {recording?`Stop recording · ${Math.floor(recordingSeconds/60)}:${String(recordingSeconds%60).padStart(2,'0')}`:'Speak'}</button>{recording&&<button className="outline" onClick={cancelRecording}>Cancel</button>}<span className="hint">Enter to send · Shift + Enter for new line</span></div><button className="send" disabled={!draft.trim()||busy} onClick={()=>send()}>{busy?'Thinking…':'Send'} <span>↑</span></button></div></div><div className="privacy"><CircleHelp size={12}/> Your message/audio is sent to Groq for replies and transcription. Voice generation is local.</div></div>
   </section>}
    {page==='history'&&<section className="contentPage narrow"><div className="pageTitle"><div><div className="eyebrow">YOUR STUDY SESSIONS</div><h1>Conversation history</h1><p>Open a saved conversation and continue practicing.</p></div><div className="historyActions">{chats.length>0&&<button className="historyClear" onClick={()=>void clearAllChats()}><Trash2 size={14}/> Clear history</button>}<button className="primary" onClick={newChat}><Plus size={15}/> New conversation</button></div></div><input className="historySearch" type="search" aria-label="Search history" placeholder="Search by title, language, level or date" value={historySearch} onChange={e=>setHistorySearch(e.target.value)}/><div className="formCard historyList">{chats.length===0?<p className="fieldHint">No saved conversations yet. Your chats will appear here after your first message.</p>:!filteredChats.length?<p>No conversations match your search.</p>:filteredChats.map(c=><div className="historyEntry" key={c.id}><button className="historyItem" onClick={()=>openChat(c.id)}><span><b>{c.title||'Untitled conversation'}</b><small>{c.language.toUpperCase()} · {c.level} · {c.updated_at}</small></span><span>Open →</span></button><button className="historyDelete" onClick={()=>void removeChat(c.id,c.title)} aria-label={`Delete ${c.title||'conversation'}`} title="Delete conversation"><Trash2 size={15}/></button></div>)}</div></section>}
    {learningKind&&<section className="contentPage learningPage"><div className="pageTitle"><div><div className="eyebrow">JAPANESE STUDY LIBRARY</div><h1>{learningTitles[learningKind]}</h1><p>Save and review entries you have actually studied. JSON and .txt file imports can be filtered by JLPT level.{}</p></div><div className="learningActions learningTools"><button className="outline" aria-expanded={manageFiles} onClick={()=>setManageFiles(!manageFiles)}>Manage files</button>{manageFiles&&<div className="fileTools"><label className="jlptImportFilter">Import JLPT level<Dropdown ariaLabel="JLPT level for imports" value={importJlptLevel} options={[{value:"all",label:"All levels"},{value:"N5",label:"N5"},{value:"N4",label:"N4"},{value:"N3",label:"N3"},{value:"N2",label:"N2"},{value:"N1",label:"N1"}]} onChange={setImportJlptLevel}/></label><button className="outline" onClick={()=>void importLearningItems()}><Upload size={14}/> Import JSON</button><button className="outline" onClick={()=>void importTextLearning()}><Upload size={14}/> Import .txt</button><button className="outline" onClick={()=>void exportLearningItems()}><Download size={14}/> Export JSON</button><button className="outline" onClick={()=>void exportTextLearning()}><Download size={14}/> Export .txt</button><button className="modelRemove" disabled={!learningItems.some(item=>item.kind===learningKind)} onClick={()=>void clearLearningCategory()}><Trash2 size={14}/> Clear all entries</button></div>}<button className="outline" onClick={()=>{if(reviewActive){setReviewActive(false);return;}startLearningReview();}}>{reviewActive?'Exit review':`Review due · ${dueLearningItems(learningKind).length}`}</button><div className="addEntryMenuWrap"><button className="primary" aria-haspopup="dialog" aria-expanded={showAddEntryOptions} onClick={()=>{setReviewActive(false);setShowAddEntryOptions(open=>!open);}}><Plus size={15}/> Add entry</button>{showAddEntryOptions&&<div className="addEntryOptions" role="dialog" aria-label={`Add ${learningTitles[learningKind]} entry`}><strong>Add {learningTitles[learningKind].toLowerCase()}</strong><button className="addEntryManual" onClick={()=>{setShowAddEntryOptions(false);editLearning();}}><Plus size={14}/> Enter manually</button><span className="addEntryDivider">Add every entry from a JLPT level</span>{dictionaryImportLevel&&<span className="addEntryImporting" role="status">Adding {dictionaryImportLevel} entries to your study list…</span>}<div className="addEntryLevels">{(['N5','N4','N3','N2','N1'] as const).map(level=><button key={level} disabled={Boolean(dictionaryImportLevel)} onClick={()=>void addJlptLevel(level)}>{dictionaryImportLevel===level?'Adding…':level}</button>)}</div></div>}</div></div></div>{reviewActive?(()=>{const cards=reviewQueue.map(id=>learningItems.find(i=>i.id===id)).filter((item):item is LearningItem=>Boolean(item));const item=cards[reviewIndex];if(!item)return <div className="formCard reviewCard"><h2>Review complete</h2><p>You reached the end of today’s due {learningTitles[learningKind].toLowerCase()} cards.</p><button className="outline" onClick={()=>setReviewActive(false)}>Back to library</button></div>;const prompt=item.data.word||item.data.structure||item.data.character||'Review entry';const answer=learningKind==='vocabulary'?[item.data.reading,item.data.meaning,item.data.partOfSpeech,item.data.example].filter(Boolean).join(' · '):learningKind==='grammar'?[item.data.meaning,item.data.explanation,item.data.example].filter(Boolean).join(' · '):[item.data.onyomi,item.data.kunyomi,item.data.meanings,item.data.exampleWords].filter(Boolean).join(' · ');return <div className="formCard reviewCard"><small>{reviewIndex+1} / {reviewQueue.length} due · {item.data.jlpt||'Level not set'} · FSRS-7</small><h2>{prompt}</h2>{reviewAnswerShown?<><p>{answer||'No answer details saved for this entry yet.'}</p><p className="fieldHint">How well did you remember it?</p><div className="learningActions fsrsRatings"><button className="outline" disabled={reviewSaving} onClick={()=>void rateReviewCard(item,Rating.Again)}>Again</button><button className="outline" disabled={reviewSaving} onClick={()=>void rateReviewCard(item,Rating.Hard)}>Hard</button><button className="outline" disabled={reviewSaving} onClick={()=>void rateReviewCard(item,Rating.Good)}>Good</button><button className="primary" disabled={reviewSaving} onClick={()=>void rateReviewCard(item,Rating.Easy)}>Easy</button></div></>:<><p>Try to recall the answer, then reveal it to rate your memory.</p><button className="primary" onClick={()=>setReviewAnswerShown(true)}>Show answer</button></>}</div>;})():<div className="learningLayout"><div className="learningList"><input className="learningSearch" value={learningSearch} onChange={e=>{setLearningSearch(e.target.value);setLearningListLimit(60);}} placeholder={`Search ${learningTitles[learningKind].toLowerCase()}…`}/><LibraryFilters value={filters} change={value=>{setFilters(value);setLearningListLimit(60);}}/>{!currentLearningItems.length&&learningItems.some(i=>i.kind===learningKind)&&<p className="fieldHint">No entries match these filters.</p>}{visibleLearningItems.map(item=><div className="learningCard" key={item.id}><button className="learningOpen" onClick={()=>editLearning(item)}><b>{item.data.word||item.data.structure||item.data.character||'Untitled entry'}</b><span>{item.data.meaning||item.data.meanings||item.data.explanation||''}</span><small>{item.data.jlpt||'Level not set'} · {item.learned?'Learned':'In progress'}</small></button><button className="learningDelete" onClick={()=>removeLearning(item.id)} title="Delete entry" aria-label={`Delete ${item.data.word||item.data.structure||item.data.character||"learning entry"}`}><X size={14}/></button></div>)}{currentLearningItems.length>learningListLimit&&<button className="learningShowMore" onClick={()=>setLearningListLimit(limit=>limit+60)}>Show more · {Math.min(60,currentLearningItems.length-learningListLimit)} of {currentLearningItems.length}</button>}{currentLearningItems.length===0&&<p className="fieldHint">No entries yet. Add a real word, grammar point, or kanji you are studying.</p>}</div><div className="formCard learningForm"><h2>{learningId?'Edit entry':`New ${learningTitles[learningKind].toLowerCase()} entry`}</h2>{learningFields[learningKind].map(field=><label key={field}>{field.replace(/[A-Z]/g,m=>` ${m.toLowerCase()}`).replace(/^./,m=>m.toUpperCase())}<input value={learningDraft[field]||''} onChange={e=>setLearningDraft(v=>({...v,[field]:e.target.value}))} placeholder={field==='jlpt'?'Optional: N5–N1':''}/></label>)}<label className="check"><input type="checkbox" checked={learningDraft._learned==='true'} onChange={e=>setLearningDraft(v=>({...v,_learned:String(e.target.checked)}))}/> Mark learned</label><div className="learningActions"><button className="primary" onClick={saveLearning}><Save size={15}/> Save entry</button>{learningId&&<button className="outline" onClick={()=>editLearning()}>Cancel edit</button>}</div></div></div>}</section>}
    {page==='dictionary'&&<JlptDictionary onSave={saveDictionaryEntry}/>}
    {page==='progress'&&<section className="contentPage"><div className="pageTitle"><div><div className="eyebrow">RECORDED STUDY ACTIVITY</div><h1>Study progress</h1><p>Time counts while Kotoba is visible and you are interacting, recording, or listening.</p></div></div><div className="progressGrid"><div className="progressCard"><span>Conversations</span><b>{chats.length}</b></div><div className="progressCard"><span>Study time</span><b>{durationLabel(studyProgress.studySeconds+studyProgress.speakingSeconds+studyProgress.listeningSeconds)}</b><small>Total recorded time</small></div><div className="progressCard"><span>Daily streak</span><b>{studyProgress.streakDays}</b><small>{studyProgress.streakDays===1?'day':'days'}</small></div><div className="progressCard"><span>Speaking</span><b>{durationLabel(studyProgress.speakingSeconds)}</b><small>Microphone recording</small></div><div className="progressCard"><span>Listening</span><b>{durationLabel(studyProgress.listeningSeconds)}</b><small>Audio playback</small></div>{(['vocabulary','grammar','kanji'] as LearnKind[]).map(kind=><div className="progressCard" key={kind}><span>{learningTitles[kind]} learned</span><b>{learningItems.filter(i=>i.kind===kind&&i.learned).length}</b><small>{learningItems.filter(i=>i.kind===kind).length} saved</small></div>)}</div><LevelProgress items={learningItems}/><div className="formCard studyChart"><h2>Last 7 days</h2><div className="studyBars">{studyProgress.daily.map(day=>{const max=Math.max(60,...studyProgress.daily.map(item=>item.totalSeconds));const height=day.totalSeconds?Math.max(6,day.totalSeconds/max*100):0;return <div className="studyDay" key={day.day} title={`${day.day}: ${durationLabel(day.totalSeconds)}`}><div className="studyBarTrack"><span style={{height:`${height}%`}}/></div><small>{day.day.slice(5)}</small></div>})}</div><p className="fieldHint">Daily totals come from activity recorded on this device.</p></div></section>}
    {page==='voices'&&<section className="contentPage"><div className="pageTitle"><div><div className="eyebrow">LOCAL SPEECH GENERATION</div><h1>Voice studio</h1><p>Install models, switch engines and create the voice that fits your tutor. Python setup is automatic when needed; voice model weights are downloaded separately.</p></div><div className="workerActions">{workerInstalling?<button className="workerButton" onClick={()=>void pauseWorkerInstall()}>Pause installation</button>:<>{workerInstalled&&<button className="outline" disabled={workerBusy} onClick={()=>void installWorker()}>{selectedModel==='chatterbox-multilingual'?'Repair / enable GPU':'Repair worker'}</button>}{!workerInstalled?<button className="workerButton" disabled={workerBusy} onClick={()=>void installWorker()}>{workerBusy?'Preparing…':workerPartial?'Resume worker installation':'Install worker'}</button>:<button className={workerRunning?'workerButton running':'workerButton'} disabled={workerBusy} onClick={()=>workerRunning?stopWorker():startWorker(selectedModel)}>{workerRunning?'Stop worker':'Start worker'}</button>}</>}</div></div>
     <div className="engineBanner"><div className="engineIcon"><AudioLines size={22}/></div><div><b>Active engine</b><p>{selected?.name||'Chatterbox Multilingual'} · {selected?.installed?'Installed':'Default selection'}</p><small className="workerStatus">{workerStatus}</small></div><Dropdown ariaLabel="Active TTS engine" value={selectedModel} options={models.map(model=>({value:model.id,label:model.name}))} onChange={selectModel}/><button className="outline" onClick={checkWorker}>Check</button></div>
    <div className="voicePreviewPanel"><label>Preview text<textarea rows={2} maxLength={1000} value={voicePreviewText} onChange={event=>setVoicePreviewText(event.target.value)}/></label><button className="primary" disabled={audioLoadingId==='voice-studio-preview'} onClick={()=>void previewVoice()}><Play size={14}/>{audioLoadingId==='voice-studio-preview'?voiceStage:'Generate voice preview'}</button><small>Uses the selected model and this character’s voice settings. Preview audio is played in the conversation audio player and is not saved as a message.</small></div>
    <div className="sectionTitle"><div><h2>Model library</h2><p>Download model weights directly from their official Hugging Face repositories.</p></div><span>{models.length} models</span></div>
     <div className="modelGrid">{models.map(m=><div className="modelCard" key={m.id}><div className="modelTop"><div className="modelIcon">{m.family==='Qwen3-TTS'?'Q':'C'}</div><span className="modelFamily">{m.family}</span>{m.recommended&&<span className="recommended">{m.default?'Default · Recommended':'Recommended'}</span>}</div><h3>{m.name}</h3><p>{m.description}</p><div className="modelMeta"><span>{m.size}</span><span>{m.installed?'Downloaded':'Not installed'}</span></div><div className="modelButtons">{m.installed?<><button className="outline" disabled={selectedModel===m.id} onClick={()=>selectModel(m.id)}>{selectedModel===m.id?'Selected':'Use model'}</button><button className="modelRemove" onClick={()=>removeModel(m)}>Remove</button></>:downloadProgress[m.id]&&["starting","preparing_cli","downloading"].includes(downloadProgress[m.id].status)?<div className="modelDownloadProgress"><div><span>{downloadProgress[m.id].status==="preparing_cli"?"Preparing fast download support (first use)":downloadProgress[m.id].status==="starting"?"Preparing download":"Downloading"}</span><b>{Math.floor(downloadProgress[m.id].percent)}%</b></div><progress max={100} value={downloadProgress[m.id].percent}/><small>{fileSizeLabel(downloadProgress[m.id].downloadedBytes)} / {downloadProgress[m.id].totalBytes?fileSizeLabel(downloadProgress[m.id].totalBytes):"estimating size"}</small><button className="modelRemove" onClick={()=>void cancelModelDownload(m)}>Cancel download</button></div>:(downloadProgress[m.id]?.status==="error"?<div className="modelDownloadProgress"><button className="primary" onClick={()=>void installModel(m)}><Download size={14}/>Retry / resume</button><button className="modelRemove" onClick={()=>void deletePartialModelDownload(m)}><Trash2 size={13}/> Delete partial download</button></div>:<button className="primary" onClick={()=>void installModel(m)}><Download size={14}/>Download model</button>)}</div><a href={`https://huggingface.co/${m.repo}`} target="_blank" rel="noreferrer">Model card ↗</a></div>)}</div>
    <div className="noticeBox"><Sparkles size={17}/><div><b>More engines can be added</b><p>The adapter system is designed for Chatterbox, Qwen3-TTS, and future engines such as F5-TTS, CosyVoice and XTTS. Each engine gets its own isolated Python environment.</p></div></div>
   </section>}
   {page==='characters'&&<section className="contentPage narrow"><div className="pageTitle"><div><div className="eyebrow">PERSONALITY & LEARNING</div><h1>Character studio</h1><p>Shape your tutor's personality, language pair and learning style.</p></div></div><div className="formCard"><section className="characterLibraryBar"><label>Choose saved character<Dropdown ariaLabel="Choose saved character" value={activeCharacterId} options={characters.map(item=>({value:item.id,label:item.name||"Unnamed character"}))} onChange={value=>void switchCharacter(value)}/></label><div className="characterLibraryActions"><button className="outline" onClick={()=>void duplicateCharacter()}><Copy size={14}/> Duplicate</button><button className="outline" onClick={()=>void importCharacterFile()}><Upload size={14}/> Import</button><button className="outline" onClick={()=>void exportCharacter()}><Download size={14}/> Export</button><button className="modelRemove" disabled={characters.length<=1} onClick={()=>void deleteCharacter()}><Trash2 size={14}/> Delete</button><button className="primary" onClick={()=>void createCharacter()}><Plus size={15}/> Save & create new</button></div></section><section className="characterAvatarEditor"><div className="characterAvatarPreview">{character.avatar_data_url?<img src={character.avatar_data_url} alt={`${character.name} profile picture`}/>:<Bot size={25}/>}</div><div className="characterAvatarInfo"><b>Character profile picture</b><p>Choose a PNG, JPG, GIF, or WebP image under 2 MB.</p><div className="learningActions"><button className="outline" onClick={()=>void importCharacterAvatar()}><ImagePlus size={15}/>{character.avatar_data_url?"Change picture":"Choose picture"}</button>{character.avatar_data_url&&<button className="outline" onClick={()=>void removeCharacterAvatar()}><X size={15}/> Remove</button>}</div></div></section><label>Character name<input value={character.name} onChange={e=>setCharacter({...character,name:e.target.value})}/></label><div className="twoCol"><label>Target language<input value={character.target_language} onChange={e=>setCharacter({...character,target_language:e.target.value})}/></label><label>Native language<input value={character.native_language} onChange={e=>setCharacter({...character,native_language:e.target.value})}/></label></div><label>Personality<textarea rows={4} value={character.personality} onChange={e=>setCharacter({...character,personality:e.target.value})}/></label><label>Learner level<input value={character.learner_level} onChange={e=>setCharacter({...character,learner_level:e.target.value})}/></label><section className="formSection"><div><b>Voice reference audio</b><p className="muted">Use a clear clip with one speaker and minimal background noise. Kotoba keeps a local copy; WAV is recommended.</p></div>{character.reference_audio_name&&<div className="referenceName"><AudioLines size={15}/><span>{character.reference_audio_name}</span></div>}<div className="learningActions"><button className="outline" onClick={()=>void importReferenceAudio()}><Upload size={15}/>{character.reference_audio_id?"Change reference audio":"Choose reference audio"}</button>{character.reference_audio_id&&<button className="outline" onClick={()=>void removeReferenceAudio()}><X size={15}/> Remove</button>}</div>{character.reference_audio_id&&<label>Reference audio transcript (required for voice cloning)<textarea rows={2} value={character.reference_audio_text??""} onChange={e=>setCharacter({...character,reference_audio_text:e.target.value})} placeholder="Type the words spoken in the reference clip"/></label>}<small className="muted">Voice cloning requires a reference clip and its exact transcript. Qwen Base uses both for voice conditioning. Chatterbox uses the clip only. Click Save character to keep changes.</small></section><section className="formSection"><div><b>Qwen CustomVoice speaker</b><p className="muted">Choose a built-in voice for either Qwen CustomVoice model. VoiceDesign and Qwen Base ignore this choice.</p></div><label>Speaker<Dropdown ariaLabel="Qwen CustomVoice speaker" value={character.voice_speaker||"Ono_Anna"} options={qwenSpeakers.map(speaker=>({value:speaker,label:speaker.replace("_"," ")}))} onChange={value=>setCharacter({...character,voice_speaker:value})}/></label></section><section className="formSection"><div><b>Voice description or design</b><p className="muted">Optional prompt used by Qwen VoiceDesign and 1.7B CustomVoice models. Describe delivery, tone, age impression, texture, or accent. Example: “Warm, gentle Japanese voice, clear articulation, steady pace.”</p></div><label>Voice design<textarea rows={3} maxLength={1000} value={character.voice_description??""} onChange={e=>setCharacter({...character,voice_description:e.target.value})} placeholder="Describe how this character should sound"/></label><small className="muted">This prompt is ignored by Chatterbox, Qwen Base, and Qwen 0.6B CustomVoice. Leave it blank to use the selected model’s default style.</small></section><label>Extra tutor rules<textarea rows={3} value={character.extra_rules.join('\\n')} onChange={e=>setCharacter({...character,extra_rules:e.target.value.split('\\n').filter(Boolean)})} placeholder="One rule per line"/></label><button className="primary" onClick={()=>void saveCharacter()}><Save size={15}/> Save character</button></div></section>}
    {page==='settings'&&<section className="contentPage narrow"><div className="pageTitle"><div><div className="eyebrow">APP CONFIGURATION</div><h1>Settings</h1><p>Connect your AI provider and local speech worker.</p></div></div><AudioDevices player={playbackElement.current}/><div className="formCard"><h2>Groq API</h2><label>API key<input type="password" value={apiKey} onChange={e=>setApiKey(e.target.value)} placeholder="gsk_…"/></label><p className="fieldHint">Used for chat completions and Whisper transcription. Obtain a key from console.groq.com.</p><label>Preferred Groq model<input value={aiModel} onChange={e=>setAiModel(e.target.value)} placeholder="openai/gpt-oss-120b"/></label><p className="fieldHint">If this model is unavailable, Kotoba tries the built-in fallback models.</p><hr/><h2>Local TTS worker</h2><label>Worker URL<input value={ttsUrl} onChange={e=>setTtsUrl(e.target.value)}/></label><p className="fieldHint">Default: http://127.0.0.1:17494. Qwen routes to port 17495.</p><label>Chatterbox speech speed<Dropdown ariaLabel="Chatterbox speech speed" value={String(playbackSpeed)} options={[{value:'0.65',label:'0.65× · Extra slow'},{value:'0.75',label:'0.75× · Slow'},{value:'0.8',label:'0.8× · Recommended'},{value:'0.9',label:'0.9× · Slightly slow'},{value:'1',label:'1× · Normal'},{value:'1.1',label:'1.1× · Fast'}]} onChange={value=>setPlaybackSpeed(Number(value))}/></label><p className="fieldHint">Chatterbox-specific voice-rate adjustment. The generated WAV is not modified.</p><label>Generated audio playback speed<Dropdown ariaLabel="Generated audio playback speed" value={String(generatedAudioSpeed)} options={[{value:"0.5",label:"0.5× · Very slow"},{value:"0.65",label:"0.65× · Slow"},{value:"0.75",label:"0.75× · Relaxed"},{value:"0.9",label:"0.9× · Slightly slow"},{value:"1",label:"1× · Normal"},{value:"1.1",label:"1.1× · Slightly fast"},{value:"1.25",label:"1.25× · Fast"},{value:"1.5",label:"1.5× · Very fast"}]} onChange={value=>setGeneratedAudioSpeed(Number(value))}/></label><p className="fieldHint">Playback speed for generated audio from every voice model. Pitch is preserved, and downloads remain at the original speed. Save settings to keep this choice.</p><hr/><h2>Interface</h2><label>UI zoom<Dropdown ariaLabel="UI zoom" value={String(uiZoom)} options={[{value:"0.8",label:"80% · Compact"},{value:"0.9",label:"90% · Small"},{value:"1",label:"100% · Default"},{value:"1.1",label:"110% · Comfortable"},{value:"1.2",label:"120% · Large"},{value:"1.3",label:"130% · Extra large"},{value:"1.4",label:"140%"},{value:"1.5",label:"150%"}]} onChange={value=>setUiZoom(Number(value))}/></label><p className="fieldHint">Scales the whole interface, including Japanese example text. Applies immediately; save settings to keep it.</p><hr/><h2>Conversation</h2><label className="check"><input type="checkbox" checked={showTokenUsage} onChange={e=>setShowTokenUsage(e.target.checked)}/> Show Groq token usage under tutor replies</label><label className="check"><input type="checkbox" checked={autoPlay} onChange={e=>setAutoPlay(e.target.checked)}/> Automatically play tutor replies</label><label className="check"><input type="checkbox" checked={autoSend} onChange={e=>setAutoSend(e.target.checked)}/> Automatically send recognized speech</label><button className="primary" onClick={saveSettings}><Save size={15}/> Save settings</button><hr/><h2>Data backup</h2><p className="fieldHint">Export conversations, learning entries, settings, and imported voice references to one portable backup file.</p><div className="learningActions"><button className="outline" onClick={()=>void exportDataBackup()}><Download size={14}/> Export backup</button><button className="outline" onClick={()=>void restoreDataBackup()}><Upload size={14}/> Restore backup</button></div><p className="fieldHint">The Groq API key is stored in your operating-system credential vault and is not included in backups. Enter it again when restoring on another device.</p></div></section>}
   {avatarCropSource&&<div className="avatarCropOverlay" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setAvatarCropSource("");}}><section className="avatarCropDialog" role="dialog" aria-modal="true" aria-labelledby="avatar-crop-title"><h2 id="avatar-crop-title">Crop profile picture</h2><p>Adjust the framing for the circular avatar. The saved crop is used consistently in chat.</p><div className="avatarCropFrame"><img ref={avatarCropImage} src={avatarCropSource} alt="Profile picture crop preview" draggable={false} onLoad={event=>setAvatarCropDimensions({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight})} style={{width:avatarCropWidth||260,height:avatarCropHeight||260,left:-((avatarCropWidth-260)*avatarCropX/100),top:-((avatarCropHeight-260)*avatarCropY/100),opacity:avatarCropDimensions.width?1:0}}/></div><label>Horizontal<input type="range" min="0" max="100" value={avatarCropX} onChange={event=>setAvatarCropX(Number(event.target.value))}/><output>{avatarCropX}%</output></label><label>Vertical<input type="range" min="0" max="100" value={avatarCropY} onChange={event=>setAvatarCropY(Number(event.target.value))}/><output>{avatarCropY}%</output></label><label>Zoom<input type="range" min="1" max="3" step="0.05" value={avatarCropZoom} onChange={event=>setAvatarCropZoom(Number(event.target.value))}/><output>{avatarCropZoom.toFixed(1)}×</output></label><div className="avatarCropActions"><button className="outline" onClick={()=>setAvatarCropSource("")}>Cancel</button><button className="primary" disabled={!avatarCropDimensions.width} onClick={applyAvatarCrop}><ImagePlus size={15}/> Use this crop</button></div></section></div>}
   {notice&&<button type="button" className="toast" onClick={()=>setNotice('')} aria-label="Dismiss notification">{notice}<X size={14}/></button>}
  </main>
 </div>
}

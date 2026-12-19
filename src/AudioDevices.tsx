import {useEffect,useState} from 'react';
import Dropdown from './Dropdown';

const inputKey='kotoba.microphone';
const outputKey='kotoba.speaker';

export function microphoneConstraints():MediaStreamConstraints{
  const deviceId=localStorage.getItem(inputKey);
  return {audio:deviceId?{deviceId:{exact:deviceId}}:true};
}

export async function routeAudio(element:HTMLAudioElement){
  const id=localStorage.getItem(outputKey)||'';
  if(typeof element.setSinkId==='function' && element.sinkId!==id)await element.setSinkId(id);
}

export function AudioDevices({player}:{player:HTMLAudioElement|null}){
  const [devices,setDevices]=useState<MediaDeviceInfo[]>([]);
  const [input,setInput]=useState(localStorage.getItem(inputKey)||'');
  const [output,setOutput]=useState(localStorage.getItem(outputKey)||'');
  const [error,setError]=useState('');
  useEffect(()=>{
    const media=navigator.mediaDevices;
    if(!media?.enumerateDevices)return;
    let current=true;
    const refresh=()=>media.enumerateDevices().then(list=>{if(current)setDevices(list);})
      .catch(()=>{if(current)setError('Device discovery unavailable. Check system audio permissions.');});
    void refresh();
    media.addEventListener?.('devicechange',refresh);
    return ()=>{current=false;media.removeEventListener?.('devicechange',refresh);};
  },[]);
  function options(kind:MediaDeviceKind,value:string){
    const choices=devices.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=='default')
      .map((d,i)=>({label:d.label||'Device '+(i+1),value:d.deviceId}));
    if(value&&!choices.some(o=>o.value===value))choices.unshift({label:'Device unavailable',value});
    return [{label:'System default',value:''},...choices];
  }
  async function selectOutput(id:string){
    try{
      await (player||new Audio()).setSinkId(id);
      localStorage.setItem(outputKey,id);setOutput(id);setError('');
    }catch{setError('Could not switch speakers. Check device access or choose the system default.');}
  }
  return <section className="formCard deviceSettings">
    <h2>Audio devices</h2>
    <label>Microphone<Dropdown ariaLabel="Microphone" value={input} options={options('audioinput',input)} onChange={id=>{localStorage.setItem(inputKey,id);setInput(id);}}/></label>
    {typeof HTMLMediaElement.prototype.setSinkId==='function'?
      <label>Speakers<Dropdown ariaLabel="Speakers" value={output} options={options('audiooutput',output)} onChange={selectOutput}/></label>
      :<p className="fieldHint">Choose speakers in system sound settings.</p>}
    <p className="fieldHint">Saved on this device. If devices are missing, allow microphone access with Speak and return here.</p>
    {error&&<p role="alert">{error}</p>}
  </section>;
}

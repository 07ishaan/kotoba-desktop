use base64::Engine;
use futures_util::StreamExt;
use keyring::{Entry, Error as KeyringError};
use reqwest::{Client, multipart};
use rusqlite::{backup::Backup, params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use std::{collections::HashMap, fs::{self,OpenOptions}, io::Read, path::{Component,PathBuf}, process::{Child, Command, Stdio}, sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}}};
use tauri::{ipc::Channel, Manager};

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(default)]
struct Settings {
    api_key: String,
    ai_model: String,
    tts_url: String,
    selected_model: String,
    character: Value,
    characters: Vec<Value>,
    active_character_id: String,
    auto_play: bool,
    auto_send: bool,
    playback_speed: f32,
    conversation_mode: String,
    correction_intensity: String,
    #[serde(default, skip_serializing_if="Option::is_none")]
    show_token_usage: Option<bool>,
    #[serde(default, skip_serializing_if="Option::is_none")]
    generated_audio_speed: Option<f32>,
    #[serde(default, skip_serializing_if="Option::is_none")]
    ui_zoom: Option<f32>,
}
struct AppState { db: Mutex<Connection>, settings_path: PathBuf, download_cancellations:Mutex<HashMap<String,Arc<AtomicBool>>>, hf_cli_install:tokio::sync::Mutex<()> }
#[derive(Serialize, Deserialize)]
struct DataBackup { format_version:u32, created_at:String, settings:Settings, database_base64:String, voice_references:Vec<BackupReference> }
#[derive(Serialize, Deserialize)]
struct BackupReference { filename:String, audio_base64:String }
const CREDENTIAL_SERVICE:&str="com.ishaan.kotoba";
const CREDENTIAL_ACCOUNT:&str="groq-api-key";
#[derive(Default)]
struct WorkerState { children: Mutex<HashMap<String,Child>> }
struct InstallJob { cancelled: Arc<AtomicBool>, child: Option<Child> }
#[derive(Default)]
struct InstallState { jobs: Mutex<HashMap<String,InstallJob>> }
fn stop_install_jobs(state:&InstallState){
    if let Ok(mut jobs)=state.jobs.lock(){
        for job in jobs.values_mut(){
            job.cancelled.store(true,Ordering::SeqCst);
            if let Some(child)=job.child.as_mut(){terminate_process_tree(child);}
            job.child=None;
        }
    }
}
impl Drop for InstallState { fn drop(&mut self){stop_install_jobs(self);} }
fn shutdown_workers(workers:&WorkerState){
    if let Ok(mut children)=workers.children.lock(){
        for child in children.values_mut(){terminate_process_tree(child);}
        children.clear();
    }
}
fn terminate_process_tree(child:&mut Child){
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let pid=child.id().to_string();
        let mut command=Command::new("taskkill");
        command.args(["/PID",pid.as_str(),"/T","/F"]).creation_flags(0x08000000).stdout(Stdio::null()).stderr(Stdio::null());
        let _=command.status();
    }
    #[cfg(any(target_os="linux",target_os="macos"))]
    {
        let process_group=-(child.id() as i32);
        unsafe{libc::kill(process_group,libc::SIGTERM);}
        for _ in 0..20{
            if unsafe{libc::kill(process_group,0)}!=0{break;}
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        unsafe{libc::kill(process_group,libc::SIGKILL);}
    }
    let _=child.kill();
    let _=child.wait();
}
impl Drop for WorkerState {
    fn drop(&mut self){if let Ok(children)=self.children.get_mut(){for child in children.values_mut(){terminate_process_tree(child);}}}
}

fn app_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir);
    let p = base.join("VoiceLanguageTutor");
    let _ = fs::create_dir_all(&p);
    p
}
fn read_settings(path: &PathBuf) -> Settings {
    let mut settings = fs::read_to_string(path).ok().and_then(|s| serde_json::from_str::<Settings>(&s).ok()).unwrap_or_default();
    if !settings.playback_speed.is_finite() || !(0.5..=1.5).contains(&settings.playback_speed) {
        settings.playback_speed = 0.8;
    }
    if settings.ui_zoom.map_or(true, |zoom| !zoom.is_finite() || !(0.8..=1.5).contains(&zoom)) {
        settings.ui_zoom = Some(1.0);
    }
    normalize_character_library(&mut settings);
    settings
}
fn normalize_character_library(settings:&mut Settings){
    if settings.character.is_object() && settings.character["id"].as_str().unwrap_or("").is_empty(){settings.character["id"]=json!("character-default");}
    for (index,character) in settings.characters.iter_mut().enumerate(){
        if character.is_object() && character["id"].as_str().unwrap_or("").is_empty(){character["id"]=json!(format!("character-{}",index+1));}
    }
    if settings.characters.is_empty() && settings.character.is_object(){settings.characters.push(settings.character.clone());}
    if settings.character.is_object(){
        let id=settings.character["id"].as_str().unwrap_or("").to_string();
        if !id.is_empty() && !settings.characters.iter().any(|item|item["id"].as_str()==Some(id.as_str())){settings.characters.push(settings.character.clone());}
    }
    if settings.active_character_id.is_empty(){settings.active_character_id=settings.character["id"].as_str().unwrap_or("").to_string();}
    if settings.active_character_id.is_empty(){settings.active_character_id=settings.characters.first().and_then(|item|item["id"].as_str()).unwrap_or("").to_string();}
    if let Some(active)=settings.characters.iter().find(|item|item["id"].as_str()==Some(settings.active_character_id.as_str())){settings.character=active.clone();}
}
fn write_settings(path: &PathBuf, settings: &Settings) -> Result<(), String> {
    let mut settings = settings.clone();
    settings.api_key.clear();
    if !settings.playback_speed.is_finite() || !(0.5..=1.5).contains(&settings.playback_speed) {
        settings.playback_speed = 0.8;
    }
    if settings.ui_zoom.map_or(true, |zoom| !zoom.is_finite() || !(0.8..=1.5).contains(&zoom)) {
        settings.ui_zoom = Some(1.0);
    }
    normalize_character_library(&mut settings);
    fs::write(path, serde_json::to_vec_pretty(&settings).map_err(|e|e.to_string())?).map_err(|e|e.to_string())
}
fn credential_entry()->Result<Entry,String>{Entry::new(CREDENTIAL_SERVICE,CREDENTIAL_ACCOUNT).map_err(|_|"Could not access the operating-system secure credential store.".to_string())}
fn secure_api_key()->Result<Option<String>,String>{
    match credential_entry()?.get_password(){
        Ok(key)=>Ok(Some(key)),
        Err(KeyringError::NoEntry)=>Ok(None),
        Err(_)=>Err("Could not read the Groq key from the operating-system secure credential store. Unlock or enable your desktop keyring and retry.".into()),
    }
}
fn store_api_key(key:&str)->Result<(),String>{
    let entry=credential_entry()?;
    if key.is_empty(){
        match entry.delete_credential(){Ok(())|Err(KeyringError::NoEntry)=>Ok(()),Err(_)=>Err("Could not remove the Groq key from secure storage.".into())}
    }else{entry.set_password(key).map_err(|_|"Could not save the Groq key to the operating-system secure credential store.".to_string())}
}
fn load_settings_with_secret(path:&PathBuf)->Result<Settings,String>{
    let mut settings=read_settings(path);
    if let Some(key)=secure_api_key()?{
        let had_legacy_key=!settings.api_key.is_empty();settings.api_key=key;
        if had_legacy_key{write_settings(path,&settings)?;}
        return Ok(settings);
    }
    if !settings.api_key.trim().is_empty(){
        let legacy_key=settings.api_key.clone();
        store_api_key(&legacy_key)?;
        settings.api_key=legacy_key;
        write_settings(path,&settings)?;
    }else{settings.api_key.clear();}
    Ok(settings)
}
fn groq_key(supplied:&str)->String {
    if !supplied.is_empty(){return supplied.to_string();}
    secure_api_key().ok().flatten().unwrap_or_default()
}

#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct ChatRequest { history: Vec<Value>, learner_level:String, response_length:String, conversation_mode:String, correction_intensity:String, character:Value, api_key:String, ai_model:String }
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct TokenUsage{prompt_tokens:u64,completion_tokens:u64,total_tokens:u64,model:String}
#[derive(Serialize)]
struct ChatReply { target:String, translation:String, note:String, usage:TokenUsage }
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
struct ChatStreamEvent{content:String}
#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct CorrectionRequest { text:String, language_code:String, learner_level:String, character:Value, api_key:String, ai_model:String }
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct CorrectionReply { corrected:String, natural:String, explanation:String, grammar:String, example:String, was_correct:bool }

fn system_prompt(c:&Value, level:&str, length:&str, mode:&str, correction_intensity:&str)->String {
    let name=c["name"].as_str().unwrap_or("Tutor");
    let target=c["target_language"].as_str().unwrap_or("Japanese");
    let native=c["native_language"].as_str().unwrap_or("English");
    let personality=c["personality"].as_str().unwrap_or("Friendly and patient.");
    let length_rule=match length {"short"=>"Keep each target-language reply to one concise sentence.","detailed"=>"Give 3 to 5 clear sentences with useful detail.",_=>"Keep each target-language reply to 1 to 3 short sentences."};
    let delivery_rule="Keep the written punctuation natural.";
    let mode_rule=match mode {
        "immersion"=>"Use Japanese immersion: keep the conversation in Japanese, avoid unsolicited English, and explain only when the learner asks or is clearly stuck.",
        "grammar"=>"Practice one useful grammar pattern at a time. Invite the learner to use it, then explain its use briefly in the native-language note.",
        "vocabulary"=>"Teach useful words in context. Reuse a small number of target words naturally and explain their readings and meanings in the native-language note.",
        "roleplay"=>"Maintain a clear roleplay scene and stay in character. Let the learner drive the interaction and avoid breaking the scene for routine explanations.",
        "interview"=>"Act as an interviewer. Ask one focused question at a time, wait for the learner's answer, and give concise feedback before the next question.",
        "jlpt"=>"Prepare the learner for their selected JLPT level. Use level-appropriate grammar and vocabulary, and explain relevant exam patterns in the native-language note.",
        "daily"=>"Practice practical everyday conversation such as greetings, shopping, travel, food, and plans. Keep examples natural and culturally appropriate.",
        "listening"=>"Use short, natural spoken-style target-language turns. Ask a simple comprehension question after a short exchange; do not reveal a translation unless requested.",
        _=>"Have a natural, learner-led conversation and introduce learning points only when useful.",
    };
    let correction_rule=match correction_intensity {
        "none"=>"Do not correct routine learner mistakes unless the learner asks or the error makes the meaning unclear.",
        "light"=>"Correct only errors that change meaning or repeat. Keep any correction brief and do not interrupt the flow.",
        "detailed"=>"When correcting a meaningful mistake, include the original, corrected sentence, a natural alternative, a short explanation, the relevant grammar point, and one example in the native-language note. Do not invent errors.",
        _=>"Correct important mistakes without interrupting every turn. Give a concise correction and explanation in the native-language note when it will help.",
    };
    let extra=c["extra_rules"].as_array().map(|a|a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n- ")).unwrap_or_default();
    format!("You are {name}, a {target} tutor. Speak in character, never as an AI assistant.\nPersonality: {personality}\nLearner is a native {native} speaker studying {target} at {level}.\nPractice mode: {mode_rule}\nCorrection preference: {correction_rule}\nDelivery: {delivery_rule}\nRules:\n- Reply only in {target}, using vocabulary and grammar for {level}.\n- {length_rule}\n- Keep the conversation going and ask a relevant follow-up when appropriate for the practice mode.\n- Always provide a complete, natural {native} translation of your entire target-language reply. Do this on every turn, including immersion mode. The app independently controls whether the learner sees it. Never omit or replace the translation with a correction.\n- Put optional correction or learning explanation in the separate note field; the note must never replace or be mixed into the translation. Leave note empty when no useful note is needed.\n- Never mix {native} into the target-language reply. Never put labels such as 'Japanese:', 'Native:', 'Translation:', 'Correction:', or 'No correction needed' in target, translation, or note. Do not include square-bracketed stage directions, meta text, status lines, or internal instructions.\n- {extra}\nReturn exactly one JSON object and no surrounding prose, with all three keys: {{\"target\":\"reply only in {target}\",\"translation\":\"complete {native} translation of target\",\"note\":\"optional concise {native} learning note, otherwise empty string\"}}")
}
fn split_inline_annotation(value:&str)->(String,String){
    let lower=value.to_ascii_lowercase();
    let markers=[",\"correction:",", \"correction:"," correction:",",\"no correction needed",", \"no correction needed"," no correction needed"];
    let found=markers.iter().filter_map(|marker|lower.find(marker).map(|index|(index,*marker))).min_by_key(|(index,_)|*index);
    let (target,annotation)=if let Some((index,marker))=found{(&value[..index],Some(value[index+marker.len()..].trim()))}else{(value,None)};
    let target=target.trim().trim_end_matches(|c:char|c==','||c=='\"'||c=='`').trim().trim_start_matches('"').trim_end_matches('"').trim().to_string();
    let annotation=annotation.unwrap_or("").trim().trim_end_matches('}').trim().trim_end_matches('"').trim().trim_end_matches('.').trim().to_string();
    let note=if annotation.to_ascii_lowercase().starts_with("correction:"){annotation["correction:".len()..].trim().to_string()}else{String::new()};
    (target,note)
}
fn clean_native_note(value:&str)->String{
    let trimmed=remove_square_bracket_notes(value.trim().trim_matches('"').trim());
    let lower=trimmed.to_ascii_lowercase();
    if lower.is_empty()||lower=="no correction needed"||lower=="no correction needed."{return String::new();}
    for label in ["learning note:","explanation:","correction:","note:"]{if lower.starts_with(label){return trimmed[label.len()..].trim().to_string();}}
    trimmed.to_string()
}
fn remove_square_bracket_notes(value:&str)->String{
    let mut depth=0usize;let mut out=String::with_capacity(value.len());
    for ch in value.chars(){match ch{'['=>depth+=1,']' if depth>0=>depth-=1,_ if depth==0=>out.push(ch),_=>{}}}
    out
}
fn strip_leading_label(value:String,labels:&[&str])->String{
    let trimmed=value.trim();let lower=trimmed.to_ascii_lowercase();
    for label in labels{if lower.starts_with(label){return trimmed[label.len()..].trim().to_string();}}
    trimmed.to_string()
}
fn clean_target_text(value:&str)->String{
    let unwrapped=value.trim().trim_matches('`').trim();
    let without_notes=remove_square_bracket_notes(unwrapped);
    let mut lines=Vec::new();
    for line in without_notes.lines(){
        let line=line.trim();let lower=line.to_ascii_lowercase();
        if line.is_empty()||lower=="native"||lower=="translation"||lower=="no correction needed"||lower.starts_with("native:")||lower.starts_with("translation:")||lower.starts_with("english:")||lower.starts_with("correction:"){continue;}
        let clean=strip_leading_label(line.to_string(),&["japanese:","target:","reply:"]);
        if !clean.is_empty(){lines.push(clean);}
    }
    lines.join("\n").trim().trim_matches('"').trim().to_string()
}
fn clean_translation_text(value:&str)->String{
    let clean=remove_square_bracket_notes(value.trim().trim_matches('`').trim());
    let clean=strip_leading_label(clean,&["english translation:","translation:","english:","native language:","native:"]);
    clean.lines().map(str::trim).filter(|line|!line.is_empty()&&line.to_ascii_lowercase()!="native"&&line.to_ascii_lowercase()!="translation").collect::<Vec<_>>().join("\n").trim().trim_matches('"').trim().to_string()
}
fn parse_reply(s:&str)->(String,String,String){
    let trimmed=s.trim();
    let parsed=serde_json::from_str::<Value>(trimmed).or_else(|_|{
        let a=trimmed.find('{').ok_or_else(|| serde_json::Error::io(
            std::io::Error::new(std::io::ErrorKind::InvalidData, "No JSON object found")
        ))?;
        let b=trimmed.rfind('}').ok_or_else(|| serde_json::Error::io(
            std::io::Error::new(std::io::ErrorKind::InvalidData, "Incomplete JSON object")
        ))?;
        serde_json::from_str::<Value>(&trimmed[a..=b])
    });
    let (target,translation,note)=if let Ok(v)=parsed{
        let target=v["target"].as_str().or_else(||v["reply"].as_str()).unwrap_or(trimmed).to_string();
        let translation=v["translation"].as_str().unwrap_or("").to_string();
        let legacy=v["native"].as_str().unwrap_or("").to_string();
        let note=v["note"].as_str().or_else(||v["learning_note"].as_str()).unwrap_or("").to_string();
        let (translation,note)=if translation.trim().is_empty()&&!legacy.trim().is_empty(){
            let lower=legacy.trim().to_ascii_lowercase();
            if lower.starts_with("correction:")||lower=="no correction needed"{(String::new(),if note.trim().is_empty(){legacy}else{note})}else{(legacy,note)}
        }else{(translation,note)};
        (target,translation,note)
    }else{(trimmed.to_string(),String::new(),String::new())};
    let (target,inline_note)=split_inline_annotation(&target);
    let target=clean_target_text(&target);
    let translation=clean_translation_text(&translation);
    let note=clean_native_note(if note.trim().is_empty(){&inline_note}else{&note});
    (target,translation,note)
}
async fn recover_missing_translation(client:&Client,key:&str,model:&str,target:&str,native_language:&str)->(String,Option<TokenUsage>){
    let prompt=format!("Translate the user's tutor reply completely into natural, faithful {native_language}. Return only JSON with one required string field named translation. Do not add labels, notes, explanations, brackets, or omit any sentence. The translation toggle is controlled by the app, so always translate.");
    for json_mode in [true,false]{
        let mut body=json!({"model":model,"messages":[{"role":"system","content":prompt},{"role":"user","content":target}],"temperature":0,"stream":false,"max_tokens":500});
        if json_mode{body["response_format"]=json!({"type":"json_object"});}
        let response=match client.post("https://api.groq.com/openai/v1/chat/completions").bearer_auth(key).json(&body).send().await{Ok(response)=>response,Err(_)=>continue};
        if !response.status().is_success(){continue;}
        let response:Value=match response.json().await{Ok(value)=>value,Err(_)=>continue};
        let raw=response["choices"][0]["message"]["content"].as_str().unwrap_or("");
        let parsed=serde_json::from_str::<Value>(raw).or_else(|_|{
            let start=raw.find('{').ok_or_else(||serde_json::Error::io(std::io::Error::new(std::io::ErrorKind::InvalidData,"No translation JSON")))?;
            let end=raw.rfind('}').ok_or_else(||serde_json::Error::io(std::io::Error::new(std::io::ErrorKind::InvalidData,"Incomplete translation JSON")))?;
            serde_json::from_str::<Value>(&raw[start..=end])
        });
        let translation=parsed.ok().and_then(|value|value["translation"].as_str().map(str::to_string)).unwrap_or_else(||raw.to_string());
        let translation=clean_translation_text(&translation);
        if !translation.is_empty(){
            let usage=response.get("usage").map(|usage|TokenUsage{prompt_tokens:usage["prompt_tokens"].as_u64().unwrap_or(0),completion_tokens:usage["completion_tokens"].as_u64().unwrap_or(0),total_tokens:usage["total_tokens"].as_u64().unwrap_or(0),model:model.to_string()});
            return (translation,usage);
        }
    }
    (String::new(),None)
}

#[tauri::command]
fn load_settings(state:tauri::State<AppState>)->Result<Settings,String>{load_settings_with_secret(&state.settings_path)}
#[tauri::command]
fn save_settings(mut settings:Settings,state:tauri::State<AppState>)->Result<(),String>{
    let previous=read_settings(&state.settings_path);
    if settings.show_token_usage.is_none(){settings.show_token_usage=previous.show_token_usage.or(Some(true));}
    if settings.generated_audio_speed.is_none(){settings.generated_audio_speed=previous.generated_audio_speed.or(Some(1.0));}
    if settings.generated_audio_speed.is_some_and(|speed|!speed.is_finite()||!(0.5..=1.5).contains(&speed)){settings.generated_audio_speed=Some(1.0);}
    if settings.ui_zoom.is_none(){settings.ui_zoom=previous.ui_zoom.or(Some(1.0));}
    if settings.ui_zoom.is_some_and(|zoom|!zoom.is_finite()||!(0.8..=1.5).contains(&zoom)){settings.ui_zoom=Some(1.0);}
    if settings.characters.is_empty(){settings.characters=previous.characters;}
    if settings.active_character_id.is_empty(){settings.active_character_id=previous.active_character_id;}
    if settings.character.is_null(){settings.character=previous.character;}
    if settings.character.is_object(){
        let mut id=settings.character["id"].as_str().unwrap_or("").to_string();
        if id.is_empty(){id=if settings.active_character_id.is_empty(){"character-default".into()}else{settings.active_character_id.clone()};settings.character["id"]=json!(id);}
        settings.active_character_id=id.clone();
        if let Some(existing)=settings.characters.iter_mut().find(|item|item["id"].as_str()==Some(id.as_str())){*existing=settings.character.clone();}
        else{settings.characters.push(settings.character.clone());}
    }
    normalize_character_library(&mut settings);
    store_api_key(&settings.api_key)?;write_settings(&state.settings_path,&settings)
}
fn partial_target(raw:&str)->Option<String>{
    let marker=raw.find("\"target\"")?;let rest=&raw[marker+8..];let start=rest.find('"')?+1;let encoded=&rest[start..];let safe=encoded.trim_end_matches('\\');serde_json::from_str::<String>(&format!("\"{safe}\"" )).ok().map(|text|clean_target_text(&text))
}
#[tauri::command]
async fn chat(request:ChatRequest,on_event:Channel<ChatStreamEvent>)->Result<ChatReply,String>{
    let key=groq_key(&request.api_key);
    if key.is_empty(){return Err("Add your Groq API key in Settings.".into());}
    let client=Client::new();
    let mut msgs=vec![json!({"role":"system","content":system_prompt(&request.character,&request.learner_level,&request.response_length,&request.conversation_mode,&request.correction_intensity)})];
    for m in request.history.iter().rev().take(20).collect::<Vec<_>>().into_iter().rev(){
        let role=m["role"].as_str().unwrap_or("");
        if role=="user"||role=="assistant"{if let Some(content)=m["content"].as_str(){msgs.push(json!({"role":role,"content":content}));}}
    }
    let mut models=Vec::new();
    if !request.ai_model.trim().is_empty(){models.push(request.ai_model.trim().to_string());}
    for fallback in ["openai/gpt-oss-120b","llama-3.3-70b-versatile","llama-3.1-8b-instant"]{if !models.iter().any(|model|model==fallback){models.push(fallback.to_string());}}
    let mut last=String::from("No Groq model answered.");
    for model in models {
        for json_mode in [true,false] {
            let mut body=json!({"model":model.clone(),"messages":msgs.clone(),"temperature":0.7,"stream":true,"stream_options":{"include_usage":true},"max_tokens":if request.response_length=="short"{500}else if request.response_length=="detailed"{1800}else{1000}});
            if json_mode{body["response_format"]=json!({"type":"json_object"});}
            let response=client.post("https://api.groq.com/openai/v1/chat/completions").bearer_auth(&key).json(&body).send().await.map_err(|e|e.to_string())?;
            let status=response.status();
            if status.is_success(){
                let mut stream=response.bytes_stream();let mut buffer=Vec::new();let mut raw=String::new();let mut emitted=String::new();let mut usage=TokenUsage{prompt_tokens:0,completion_tokens:0,total_tokens:0,model:model.clone()};
                while let Some(chunk)=stream.next().await{
                    let chunk=chunk.map_err(|e|format!("Groq stream interrupted: {e}"))?;buffer.extend_from_slice(&chunk);
                    while let Some(newline)=buffer.iter().position(|byte|*byte==b'\n'){
                        let mut line=buffer.drain(..=newline).collect::<Vec<_>>();if line.last()==Some(&b'\n'){line.pop();}if line.last()==Some(&b'\r'){line.pop();}
                        let line=String::from_utf8_lossy(&line);let data=match line.strip_prefix("data:"){Some(value)=>value.trim(),None=>continue};if data=="[DONE]"{continue;}
                        let event:Value=match serde_json::from_str(data){Ok(value)=>value,Err(_)=>continue};
                        if let Some(text)=event["choices"][0]["delta"]["content"].as_str(){raw.push_str(text);let target=partial_target(&raw).unwrap_or_default();if target.len()>emitted.len()&&target.starts_with(&emitted){let delta=target[emitted.len()..].to_string();emitted=target;let _=on_event.send(ChatStreamEvent{content:delta});}}
                        if event["usage"].is_object(){usage.prompt_tokens=event["usage"]["prompt_tokens"].as_u64().unwrap_or(0);usage.completion_tokens=event["usage"]["completion_tokens"].as_u64().unwrap_or(0);usage.total_tokens=event["usage"]["total_tokens"].as_u64().unwrap_or(0);}
                    }
                }
                if !buffer.is_empty(){let line=String::from_utf8_lossy(&buffer);if let Some(data)=line.strip_prefix("data:"){if let Ok(event)=serde_json::from_str::<Value>(data.trim()){if event["usage"].is_object(){usage.prompt_tokens=event["usage"]["prompt_tokens"].as_u64().unwrap_or(0);usage.completion_tokens=event["usage"]["completion_tokens"].as_u64().unwrap_or(0);usage.total_tokens=event["usage"]["total_tokens"].as_u64().unwrap_or(0);}}}}
                let (target,mut translation,note)=parse_reply(&raw);
                if !target.trim().is_empty(){
                    if translation.is_empty(){let native_language=request.character["native_language"].as_str().unwrap_or("English");let(recovered,retry_usage)=recover_missing_translation(&client,&key,&model,&target,native_language).await;translation=recovered;if let Some(retry)=retry_usage{usage.prompt_tokens+=retry.prompt_tokens;usage.completion_tokens+=retry.completion_tokens;usage.total_tokens+=retry.total_tokens;}}
                    if target.len()>emitted.len()&&target.starts_with(&emitted){let _=on_event.send(ChatStreamEvent{content:target[emitted.len()..].to_string()});}
                    return Ok(ChatReply{target,translation,note,usage});
                }
                last=format!("{model}: Groq returned an empty reply.");
            }else{
                let txt=response.text().await.unwrap_or_default();last=format!("{model}: {status} {}",txt.chars().take(240).collect::<String>());
                if status.as_u16()==400&&json_mode{continue;}
                break;
            }
        }
    }
    Err(last)
}
#[tauri::command]
async fn correct_message(request:CorrectionRequest)->Result<CorrectionReply,String>{
    let key=groq_key(&request.api_key);if key.is_empty(){return Err("Add your Groq API key in Settings.".into());}
    let text=request.text.trim();if text.is_empty()||text.len()>4000{return Err("Choose a non-empty message under 4,000 characters.".into());}
    let target=request.character["target_language"].as_str().unwrap_or(&request.language_code);
    let native=request.character["native_language"].as_str().unwrap_or("English");
    let prompt=format!("You are a careful {target} language tutor. Evaluate the learner's exact sentence at {level}. Do not invent mistakes. If it is correct, set was_correct=true and corrected to the original sentence. Give a natural alternative only if useful. Return JSON only with string fields corrected, natural, explanation, grammar, example and boolean was_correct. Explain in {native}; corrected, natural, grammar patterns, and example must use {target}. Keep the explanation concise. Learner sentence: {text}",level=request.learner_level,text=text);
    let mut models=Vec::new();if !request.ai_model.trim().is_empty(){models.push(request.ai_model.trim().to_string());}
    for fallback in ["openai/gpt-oss-120b","llama-3.3-70b-versatile","llama-3.1-8b-instant"]{if !models.iter().any(|model|model==fallback){models.push(fallback.to_string());}}
    let client=Client::new();let mut last=String::from("No Groq model answered the correction request.");
    for model in models{
        for json_mode in [true,false]{
            let mut body=json!({"model":model.clone(),"messages":[{"role":"system","content":prompt}],"temperature":0.2,"max_tokens":900});
            if json_mode{body["response_format"]=json!({"type":"json_object"});}
            let response=client.post("https://api.groq.com/openai/v1/chat/completions").bearer_auth(&key).json(&body).send().await.map_err(|e|format!("Could not reach Groq for correction: {e}"))?;
            let status=response.status();let body_text=response.text().await.unwrap_or_default();
            if status.is_success(){
                let response:Value=serde_json::from_str(&body_text).map_err(|e|format!("Invalid Groq correction response: {e}"))?;
                let raw=response["choices"][0]["message"]["content"].as_str().unwrap_or("");
                let parsed=serde_json::from_str::<Value>(raw).or_else(|_|{let start=raw.find('{').ok_or_else(||serde_json::Error::io(std::io::Error::new(std::io::ErrorKind::InvalidData,"No JSON object")))?;let end=raw.rfind('}').ok_or_else(||serde_json::Error::io(std::io::Error::new(std::io::ErrorKind::InvalidData,"Incomplete JSON object")))?;serde_json::from_str::<Value>(&raw[start..=end])});
                if let Ok(value)=parsed{
                    let corrected=value["corrected"].as_str().unwrap_or("").trim().to_string();
                    if !corrected.is_empty(){return Ok(CorrectionReply{corrected,natural:value["natural"].as_str().unwrap_or("").to_string(),explanation:value["explanation"].as_str().unwrap_or("").to_string(),grammar:value["grammar"].as_str().unwrap_or("").to_string(),example:value["example"].as_str().unwrap_or("").to_string(),was_correct:value["was_correct"].as_bool().unwrap_or(false)});}
                }
            }
            last=format!("{model}: {status} {}",body_text.chars().take(240).collect::<String>());
            if status.as_u16()==400&&json_mode{continue;}break;
        }
    }
    Err(last)
}
#[tauri::command]
async fn transcribe(audio_base64:String,mime_type:String,language_code:String,api_key:String)->Result<String,String>{
    let key=groq_key(&api_key); if key.is_empty(){return Err("Add your Groq API key in Settings.".into());}
    let bytes=base64::engine::general_purpose::STANDARD.decode(audio_base64).map_err(|e|e.to_string())?;
    let ext=if mime_type.contains("ogg"){"ogg"}else if mime_type.contains("mp4"){"mp4"}else{"webm"};
    let part=multipart::Part::bytes(bytes).file_name(format!("recording.{ext}")).mime_str(&mime_type).map_err(|e|e.to_string())?;
    let mut form=multipart::Form::new().text("model","whisper-large-v3-turbo").part("file",part);
    if language_code!="auto"{form=form.text("language",language_code);}
    let r=Client::new().post("https://api.groq.com/openai/v1/audio/transcriptions").bearer_auth(key).multipart(form).send().await.map_err(|e|e.to_string())?;
    let status=r.status();let v:Value=r.json().await.map_err(|e|e.to_string())?;
    if !status.is_success(){return Err(v.to_string());}
    Ok(v["text"].as_str().unwrap_or("").to_string())
}
#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct TtsRequest{text:String,language_code:String,engine:String,worker_url:String,reference_audio_id:Option<String>,reference_audio_text:Option<String>,voice_description:Option<String>,voice_speaker:Option<String>}
fn synthesis_timeout_seconds(text: &str, managed: bool) -> u64 {
    if managed {
        120 + 2 * text.chars().take(390).count() as u64
    } else {
        900
    }
}

fn owns_request(expected: Option<u32>, current: Option<u32>) -> bool {
    expected.is_some() && current == expected
}

#[cfg(test)]
mod speech_tests {
    use super::*;

    #[test]
    fn timeout_counts_japanese_characters_and_caps_long_requests() {
        assert_eq!(synthesis_timeout_seconds("\u{65e5}\u{672c}", true), 124);
        assert_eq!(synthesis_timeout_seconds(&"a".repeat(5000), true), 900);
        assert_eq!(synthesis_timeout_seconds("hi", false), 900);
    }

    #[test]
    fn timeout_leaves_unmanaged_and_restarted_workers_alone() {
        assert!(!owns_request(None, None));
        assert!(!owns_request(None, Some(4)));
        assert!(!owns_request(Some(4), None));
        assert!(!owns_request(Some(4), Some(5)));
        assert!(owns_request(Some(4), Some(4)));
    }
}

#[tauri::command]
async fn synthesize(request:TtsRequest,state:tauri::State<'_,WorkerState>)->Result<String,String>{
    if request.text.trim().is_empty(){return Err("There is no text to synthesize.".into());}
    if matches!(request.engine.as_str(),"qwen3-tts-1.7b-base"|"chatterbox-multilingual"){
        if request.reference_audio_id.as_deref().map(str::trim).unwrap_or("").is_empty(){return Err("Voice cloning requires reference audio. Add it in Character Studio.".into());}
        if request.reference_audio_text.as_deref().map(str::trim).unwrap_or("").is_empty(){return Err("Voice cloning requires the exact reference audio transcript. Save it in Character Studio.".into());}
    }
    let client=Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().map_err(|e|e.to_string())?;
    let mut base=request.worker_url.trim_end_matches('/').to_string();
    if request.engine.starts_with("qwen3-tts-") && base.ends_with(":17494") {
        base.truncate(base.len()-6);
        base.push_str(":17495");
    }
    let parsed=reqwest::Url::parse(&base).map_err(|e|format!("Invalid TTS worker URL: {e}"))?;
    if parsed.scheme()!="http" || !matches!(parsed.host_str(),Some("127.0.0.1"|"localhost"|"::1")) || parsed.username()!="" || parsed.password().is_some() {
        return Err("TTS worker URL must use HTTP on localhost only.".into());
    }
    let url=format!("{base}/synthesize");
    let mut body=json!({"text":request.text.trim(),"language":request.language_code,"engine":request.engine});
    if matches!(request.engine.as_str(),"qwen3-tts-0.6b-custom"|"qwen3-tts-1.7b-custom"|"qwen3-tts-1.7b-design"){
        let description=request.voice_description.as_deref().unwrap_or("").trim();
        if description.chars().count()>1000{return Err("Voice description must be 1,000 characters or fewer.".into());}
        body["instruct"]=json!(description);
    }
    if matches!(request.engine.as_str(),"qwen3-tts-0.6b-custom"|"qwen3-tts-1.7b-custom"){
        body["speaker"]=json!(request.voice_speaker.as_deref().unwrap_or("Ono_Anna"));
    }
    if let Some(reference_id)=request.reference_audio_id.as_deref(){
        if request.engine!="chatterbox-multilingual"&&request.engine!="qwen3-tts-1.7b-base"{return Err("Reference audio is supported with Chatterbox Multilingual and Qwen3-TTS Base voice cloning.".into());}
        body["reference_audio"]=json!(voice_reference_path(reference_id)?.to_string_lossy().to_string());
        if let Some(reference_text)=request.reference_audio_text.as_deref().filter(|text|!text.trim().is_empty()){
            body["reference_text"]=json!(reference_text.trim());
        }
    }
    let (worker,port)=worker_details(&request.engine)?;
    let managed_pid=if base==format!("http://127.0.0.1:{port}"){
        state.children.lock().map_err(|e|e.to_string())?.get(worker).map(Child::id)
    }else{None};
    // Limit the entire exchange, including a stalled response body. CPU inference
    // and long sentences need more time than a short GPU conversation turn.
    let seconds=synthesis_timeout_seconds(&request.text,managed_pid.is_some());
    let exchange=async {
        let response=client.post(url).json(&body).send().await.map_err(|e|format!("TTS worker request failed. {e}"))?;
        let status=response.status();
        if !status.is_success(){return Err(format!("TTS worker returned {status}: {}",response.text().await.unwrap_or_default()));}
        response.bytes().await.map_err(|e|format!("TTS audio transfer failed: {e}"))
    };
    let bytes=match tokio::time::timeout(std::time::Duration::from_secs(seconds),exchange).await{
        Ok(result)=>result?,
        Err(_)=>{
            let stalled={
                let mut children=state.children.lock().map_err(|e|e.to_string())?;
                if owns_request(managed_pid,children.get(worker).map(Child::id)){
                    children.remove(worker)
                }else{None}
            };
            if let Some(mut child)=stalled{
                tokio::task::spawn_blocking(move||terminate_process_tree(&mut child)).await.map_err(|e|e.to_string())?;
            }
            return Err(format!("{worker} synthesis timed out after {seconds}s. Retry with Play voice. Log: {}",app_dir().join("logs").join(format!("{worker}-worker.log")).display()));
        }
    };
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
struct ModelDownloadProgress{model_id:String,downloaded_bytes:u64,total_bytes:u64,percent:f64,status:String}
fn local_tree_bytes(root:&std::path::Path)->u64{
    let mut total=0u64;let mut pending=vec![root.to_path_buf()];
    while let Some(path)=pending.pop(){if let Ok(entries)=fs::read_dir(path){for entry in entries.flatten(){if let Ok(kind)=entry.file_type(){if kind.is_dir(){pending.push(entry.path());}else if kind.is_file(){total=total.saturating_add(entry.metadata().map(|meta|meta.len()).unwrap_or(0));}}}}}
    total
}
fn verify_model_manifest(root:&std::path::Path,manifest:&Value)->Result<usize,String>{
    let files=manifest.as_array().ok_or("Hugging Face returned an invalid model manifest.")?;let mut verified=0;
    for entry in files{
        let Some(oid)=entry["lfs"]["oid"].as_str() else{continue;};
        let expected=oid.strip_prefix("sha256:").unwrap_or(oid);
        if expected.len()!=64||!expected.chars().all(|ch|ch.is_ascii_hexdigit()){continue;}
        let relative=entry["path"].as_str().ok_or("Hugging Face manifest is missing a file path.")?;
        let rel=PathBuf::from(relative);
        if rel.components().any(|component|!matches!(component,Component::Normal(_))){return Err("Hugging Face manifest contained an unsafe model path.".into());}
        let path=root.join(rel);let mut file=fs::File::open(&path).map_err(|e|format!("Downloaded file {} is missing: {e}",path.display()))?;
        let mut digest=sha2::Sha256::new();let mut buffer=[0u8;1024*1024];
        loop{let count=file.read(&mut buffer).map_err(|e|format!("Could not verify {}: {e}",path.display()))?;if count==0{break;}digest.update(&buffer[..count]);}
        let actual=format!("{:x}",digest.finalize());
        if !actual.eq_ignore_ascii_case(expected){return Err(format!("Checksum verification failed for {}. Retry the model download.",relative));}
        verified+=1;
    }
    if verified==0{return Err("Hugging Face supplied no verifiable SHA-256 model files; refusing to mark this download complete.".into());}
    Ok(verified)
}
#[tauri::command]
async fn cancel_model_download(model_id:String,state:tauri::State<'_,AppState>)->Result<(),String>{
    let downloads=state.download_cancellations.lock().map_err(|e|e.to_string())?;
    let flag=downloads.get(&model_id).ok_or("No active download for this model.")?;flag.store(true,Ordering::SeqCst);Ok(())
}
#[tauri::command]
async fn download_tts_model(model_id:String,repo:String,on_progress:Channel<ModelDownloadProgress>,app:tauri::AppHandle,state:tauri::State<'_,AppState>)->Result<String,String>{
    let allowed=[("chatterbox-multilingual","ResembleAI/chatterbox"),("qwen3-tts-0.6b-custom","Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"),("qwen3-tts-1.7b-custom","Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"),("qwen3-tts-1.7b-design","Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign"),("qwen3-tts-1.7b-base","Qwen/Qwen3-TTS-12Hz-1.7B-Base")];
    if !allowed.iter().any(|(id,official_repo)|*id==model_id&&*official_repo==repo){return Err("Unknown model identifier or repository.".into());}
    let flag=Arc::new(AtomicBool::new(false));{
        let mut downloads=state.download_cancellations.lock().map_err(|e|e.to_string())?;
        if downloads.contains_key(&model_id){return Err("A download for this model is already running.".into());}
        downloads.insert(model_id.clone(),flag.clone());
    }
    let result=async{
        let client=Client::builder().timeout(std::time::Duration::from_secs(30)).build().map_err(|e|e.to_string())?;
        let manifest_url=format!("https://huggingface.co/api/models/{repo}/tree/main?recursive=true&expand=true");
        let response=client.get(manifest_url).send().await.map_err(|e|format!("Could not read the official model manifest: {e}"))?;
        if !response.status().is_success(){return Err(format!("Could not read model manifest: HTTP {}",response.status()));}
        let manifest:Value=response.json().await.map_err(|e|format!("Invalid model manifest: {e}"))?;
        let total=manifest.as_array().ok_or("Invalid model manifest returned by Hugging Face.")?.iter().filter_map(|item|item["size"].as_u64()).sum::<u64>();
        if total==0{return Err("The model manifest did not include file sizes.".into());}
        let dir=app_dir().join("models").join(&model_id);fs::create_dir_all(&dir).map_err(|e|e.to_string())?;let _=fs::remove_file(dir.join(".kotoba-installed"));
        let _=on_progress.send(ModelDownloadProgress{model_id:model_id.clone(),downloaded_bytes:0,total_bytes:total,percent:0.0,status:"preparing_cli".into()});
        let hf_cli={let _setup_guard=state.hf_cli_install.lock().await;ensure_huggingface_cli(&app).await?};
        let mut command=tokio::process::Command::new(hf_cli);command.args(["download",&repo,"--local-dir"]).arg(&dir).env("HF_HOME",app_dir().join("huggingface")).env("HF_XET_HIGH_PERFORMANCE","1").stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]{command.creation_flags(0x08000000);}
        let mut child=command.spawn().map_err(|e|format!("Hugging Face CLI 'hf' not found. Install it in the managed Qwen environment or add it to PATH: {e}"))?;
        let mut last_percent=0.0f64;
        let status=loop{
            if flag.load(Ordering::SeqCst){let _=child.kill().await;let _=child.wait().await;return Err("Model download cancelled. Run it again to resume the partial download.".into());}
            if let Some(status)=child.try_wait().map_err(|e|format!("Could not monitor model download: {e}"))?{break status;}
            let downloaded=local_tree_bytes(&dir).min(total);let percent=(downloaded as f64*100.0/total as f64).min(99.0);
            if percent>last_percent||last_percent==0.0{let _=on_progress.send(ModelDownloadProgress{model_id:model_id.clone(),downloaded_bytes:downloaded,total_bytes:total,percent,status:"downloading".into()});last_percent=percent;}
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        };
        if !status.success(){return Err(format!("Model download command failed with {status}. Retry to resume the partial download."));}
        let verified=verify_model_manifest(&dir,&manifest)?;
        fs::write(dir.join(".kotoba-installed"),format!("verified_sha256_files={verified}\n")).map_err(|e|format!("Model verified but the completion marker could not be written: {e}"))?;
        let _=on_progress.send(ModelDownloadProgress{model_id:model_id.clone(),downloaded_bytes:total,total_bytes:total,percent:100.0,status:"verified".into()});
        Ok(dir.display().to_string())
    }.await;
    if let Ok(mut downloads)=state.download_cancellations.lock(){downloads.remove(&model_id);}
    result
}
fn is_supported_model(model_id:&str)->bool{matches!(model_id,"chatterbox-multilingual"|"qwen3-tts-0.6b-custom"|"qwen3-tts-1.7b-custom"|"qwen3-tts-1.7b-design"|"qwen3-tts-1.7b-base")}
#[tauri::command]
fn list_installed_models()->Result<Vec<String>,String>{
    let root=app_dir().join("models");let mut found=Vec::new();
    for id in ["chatterbox-multilingual","qwen3-tts-0.6b-custom","qwen3-tts-1.7b-custom","qwen3-tts-1.7b-design","qwen3-tts-1.7b-base"]{
        let dir=root.join(id);
        let names=fs::read_dir(&dir).ok().into_iter().flatten().filter_map(Result::ok).filter_map(|entry|entry.file_name().into_string().ok()).collect::<Vec<_>>();
        let complete=if id=="chatterbox-multilingual"{names.iter().any(|n|n=="ve.pt")&&names.iter().any(|n|n=="s3gen.pt")&&names.iter().any(|n|n.ends_with(".safetensors"))&&names.iter().any(|n|n=="grapheme_mtl_merged_expanded_v1.json")}else{names.iter().any(|n|n=="config.json")&&names.iter().any(|n|n.ends_with(".safetensors"))};
        if dir.join(".kotoba-installed").is_file()||complete{found.push(id.to_string());}
    }
    Ok(found)
}
#[tauri::command]
fn remove_tts_model(model_id:String)->Result<(),String>{
    if !is_supported_model(&model_id){return Err("Unknown model identifier.".into());}
    let root=app_dir().join("models");let target=root.join(&model_id);
    if target.exists(){fs::remove_dir_all(target).map_err(|e|format!("Could not remove model files: {e}"))?;}
    Ok(())
}
#[tauri::command]
fn delete_partial_model_download(model_id:String,state:tauri::State<AppState>)->Result<(),String>{
    if !is_supported_model(&model_id){return Err("Unknown model identifier.".into());}
    if state.download_cancellations.lock().map_err(|e|e.to_string())?.contains_key(&model_id){return Err("Wait for the model download to stop before deleting its partial files.".into());}
    let target=app_dir().join("models").join(&model_id);
    if list_installed_models()?.contains(&model_id){return Err("This model is fully installed. Use Remove to uninstall it.".into());}
    if target.exists(){fs::remove_dir_all(&target).map_err(|e|format!("Could not delete the partial model download: {e}"))?;}
    Ok(())
}
fn worker_details(engine:&str)->Result<(&'static str,u16),String>{
    if engine=="chatterbox-multilingual"{Ok(("chatterbox",17494))}
    else if engine.starts_with("qwen3-tts-")&&is_supported_model(engine){Ok(("qwen",17495))}
    else{Err("Unknown TTS engine.".into())}
}
fn worker_python(engine:&str)->PathBuf{
    let root=app_dir().join("workers").join(engine).join(".venv");
    if cfg!(windows){root.join("Scripts").join("python.exe")}else{root.join("bin").join("python")}
}
fn huggingface_cli()->Option<PathBuf>{
    let executable=if cfg!(windows){"hf.exe"}else{"hf"};
    for engine in ["hf-cli","qwen","chatterbox"]{
        if let Some(scripts)=worker_python(engine).parent(){
            let candidate=scripts.join(executable);
            if candidate.is_file(){return Some(candidate);}
        }
    }
    std::env::var_os("PATH").and_then(|path|std::env::split_paths(&path).map(|directory|directory.join(executable)).find(|candidate|candidate.is_file()))
}
async fn ensure_huggingface_cli(app:&tauri::AppHandle)->Result<PathBuf,String>{
    if let Some(cli)=huggingface_cli(){
        let python_name=if cfg!(windows){"python.exe"}else{"python"};
        if let Some(bin_dir)=cli.parent(){
            let mut check=tokio::process::Command::new(bin_dir.join(python_name));
            check.args(["-c","import hf_xet"]);
            #[cfg(windows)] check.creation_flags(0x08000000);
            if check.status().await.map(|status|status.success()).unwrap_or(false){return Ok(cli);}
        }
        // Older installs may have `hf` but lack the Xet transfer backend. Repair the
        // dedicated environment once instead of silently falling back to slow transfers.
    }
    let script=worker_manager_script(app)?;
    #[cfg(windows)]
    let python=ensure_python311().await?;
    #[cfg(any(target_os="linux",target_os="macos"))]
    let python=ensure_python311().await?;
    #[cfg(not(any(windows,target_os="linux",target_os="macos")))]
    let python=PathBuf::from("python3.11");
    let mut command=tokio::process::Command::new(python);
    command.args([script.display().to_string(),"install".into(),"hf-cli".into()]);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let output=command.output().await.map_err(|e|format!("Could not start setup for the Hugging Face CLI: {e}"))?;
    if !output.status.success(){
        let detail=String::from_utf8_lossy(&output.stderr);
        return Err(format!("Could not download the Hugging Face CLI: {}",detail.chars().rev().take(2000).collect::<String>().chars().rev().collect::<String>()));
    }
    huggingface_cli().ok_or_else(||"Hugging Face CLI setup reported success, but its managed executable was not found.".into())
}
fn worker_environment_ready(engine:&str)->bool{
    // Pre-marker installs are valid if the original dependency checks pass.
    if app_dir().join("workers").join(engine).join(".venv").join(".kotoba-installing").exists(){return false;}
    let engine_module=if engine=="qwen"{"qwen_tts"}else{"chatterbox"};
    let modules=format!("['fastapi','uvicorn','soundfile','torch','{engine_module}']");
    let watermark_check=if engine=="chatterbox"{"import perth; ready = ready and callable(perth.PerthImplicitWatermarker);"}else{""};
    let script=format!("import importlib.util,sys; ready=all(importlib.util.find_spec(name) for name in {modules}); {watermark_check} sys.exit(0 if ready else 1)");
    let mut command=Command::new(worker_python(engine));
    command.args(["-c",&script]);
    #[cfg(windows)]
    {use std::os::windows::process::CommandExt;command.creation_flags(0x08000000);}
    command.status().map(|status|status.success()).unwrap_or(false)
}
fn worker_manager_script(app:&tauri::AppHandle)->Result<PathBuf,String>{
    let mut candidates=Vec::new();
    if let Ok(resource)=app.path().resource_dir(){candidates.push(resource.join("workers").join("manage.py"));}
    if let Ok(current)=std::env::current_dir(){candidates.push(current.join("workers").join("manage.py"));}
    candidates.into_iter().find(|p|p.is_file()).ok_or_else(||"Bundled worker manager script was not found.".into())
}
#[cfg(windows)]
fn run_hidden(program:&std::ffi::OsStr,args:&[&std::ffi::OsStr])->std::io::Result<std::process::Output>{
    use std::os::windows::process::CommandExt;
    std::process::Command::new(program).args(args).creation_flags(0x08000000).output()
}
#[cfg(windows)]
fn valid_python311(executable:&std::path::Path)->bool{
    let args=[std::ffi::OsStr::new("-c"),std::ffi::OsStr::new("import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 11) else 1)")];
    run_hidden(executable.as_os_str(),&args).map(|output|output.status.success()).unwrap_or(false)
}
#[cfg(windows)]
async fn ensure_python311()->Result<PathBuf,String>{
    // Prefer a user's existing Python. On a fresh PC, install the official
    // Python install manager with WinGet and let it provision the maintained 3.11 runtime.
    let launcher_args=[std::ffi::OsStr::new("-3.11"),std::ffi::OsStr::new("-c"),std::ffi::OsStr::new("import sys; print(sys.executable)")];
    if let Ok(output)=run_hidden(std::ffi::OsStr::new("py"),&launcher_args){
        if output.status.success(){
            let path=String::from_utf8_lossy(&output.stdout).trim().to_string();
            let executable=PathBuf::from(path);
            if valid_python311(&executable){return Ok(executable);}
        }
    }
    let manager_args=[std::ffi::OsStr::new("install"),std::ffi::OsStr::new("-y"),std::ffi::OsStr::new("3.11")];
    let manager_available=run_hidden(std::ffi::OsStr::new("pymanager"),&[std::ffi::OsStr::new("--version")]).map(|output|output.status.success()).unwrap_or(false);
    if !manager_available{
        let mut command=tokio::process::Command::new("winget");
        command.args(["install","--id","9NQ7512CXL7T","-e","--accept-package-agreements","--accept-source-agreements","--disable-interactivity","--silent"]);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let output=command.output().await.map_err(|e|format!("Could not start WinGet to set up Python. Install the official Python install manager, then retry. {e}"))?;
        if !output.status.success(){let detail=String::from_utf8_lossy(&output.stderr);return Err(format!("Python setup through WinGet failed ({}). Install Python 3.11 or the official Python install manager, then retry. {}",output.status,detail.chars().rev().take(500).collect::<String>().chars().rev().collect::<String>()));}
    }
    let install_args=manager_args;
    let output=run_hidden(std::ffi::OsStr::new("pymanager"),&install_args)
        .map_err(|e|format!("Python install manager could not be started. Install Python 3.11, then retry. {e}"))?;
    if !output.status.success(){let detail=String::from_utf8_lossy(&output.stderr);return Err(format!("Python 3.11 setup failed ({}). {}",output.status,detail.chars().rev().take(700).collect::<String>().chars().rev().collect::<String>()));}
    let args=[std::ffi::OsStr::new("-V:3.11"),std::ffi::OsStr::new("-c"),std::ffi::OsStr::new("import sys; print(sys.executable)")];
    let output=run_hidden(std::ffi::OsStr::new("pymanager"),&args).map_err(|e|format!("Could not locate the newly installed Python runtime: {e}"))?;
    if !output.status.success(){return Err("Python 3.11 was installed, but Kotoba could not start it. Restart Kotoba and retry worker setup.".into());}
    let path=String::from_utf8_lossy(&output.stdout).lines().last().unwrap_or("").trim().to_string();
    let executable=PathBuf::from(path);
    if !valid_python311(&executable){return Err("Python setup completed, but its 3.11 runtime could not be verified. Restart Kotoba and retry.".into());}
    Ok(executable)
}
#[cfg(any(target_os="linux",target_os="macos"))]
async fn ensure_python311()->Result<PathBuf,String>{
    const PYTHON_CHECK:&str="import sys; print(sys.executable) if sys.version_info[:2] == (3, 11) else sys.exit(1)";
    if let Ok(output)=tokio::process::Command::new("python3.11").args(["-c",PYTHON_CHECK]).output().await{
        if output.status.success(){
            let executable=PathBuf::from(String::from_utf8_lossy(&output.stdout).trim());
            if executable.is_file(){return Ok(executable);}
        }
    }
    let runtime=app_dir().join("runtime");
    let uv_path=runtime.join("uv").join("uv");
    let uv=if uv_path.is_file(){uv_path}else if let Ok(output)=tokio::process::Command::new("uv").arg("--version").output().await{
        if output.status.success(){PathBuf::from("uv")}else{return Err("Python 3.11 is missing. Install the user-local `uv` command, then retry Voice Studio setup.".into());}
    }else{
        let (archive_name,expected_hash)=match (std::env::consts::OS,std::env::consts::ARCH){
            ("linux","x86_64")=> ("uv-x86_64-unknown-linux-gnu.tar.gz","0bfe1e1319fcf977189b2cae1e39de6525f9412714a580b5c6d209d03e7dceab"),
            ("linux","aarch64")=> ("uv-aarch64-unknown-linux-gnu.tar.gz","9c7ffc5ef480251577f6388ef1c09b5d717a61df5b23bdbd03ebf63ee9102767"),
            ("macos","x86_64")=> ("uv-x86_64-apple-darwin.tar.gz","75e3ab5a3697d6dcc63c1a164d22e1737b7f3d14f81ee0a139eae6727f95def5"),
            ("macos","aarch64")=> ("uv-aarch64-apple-darwin.tar.gz","fd5de59c5e2bb987ee79ecfc4176973a0ad0befa8a8833e2dbf09a17678a6c21"),
            _=>return Err(format!("Automatic Python setup is not available for {} architecture {}. Install Python 3.11 manually.",std::env::consts::OS,std::env::consts::ARCH)),
        };
        const UV_VERSION:&str="0.13.15";
        let url=format!("https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/{archive_name}");
        let response=Client::builder().timeout(std::time::Duration::from_secs(180)).build().map_err(|e|format!("Could not prepare the uv download: {e}"))?
            .get(url).send().await.map_err(|e|format!("Could not download the Python setup helper: {e}"))?;
        if !response.status().is_success(){return Err(format!("Python setup helper download failed with HTTP {}.",response.status()));}
        if response.content_length().is_some_and(|size|size>30_000_000){return Err("Python setup helper download was unexpectedly large; refusing to install it.".into());}
        let bytes=response.bytes().await.map_err(|e|format!("Could not read the Python setup helper: {e}"))?;
        if bytes.len()>30_000_000{return Err("Python setup helper download was unexpectedly large; refusing to install it.".into());}
        let actual=sha2::Sha256::digest(&bytes).iter().map(|byte|format!("{byte:02x}")).collect::<String>();
        if actual!=expected_hash{return Err("Python setup helper checksum did not match its pinned official release; it was not installed.".into());}
        let uv_dir=runtime.join("uv");fs::create_dir_all(&uv_dir).map_err(|e|format!("Could not prepare the app-local Python setup folder: {e}"))?;
        let mut archive=tar::Archive::new(flate2::read::GzDecoder::new(std::io::Cursor::new(bytes)));
        let mut found=false;
        for item in archive.entries().map_err(|e|format!("The downloaded Python setup archive is invalid: {e}"))?{
            let mut entry=item.map_err(|e|format!("Could not read the Python setup archive: {e}"))?;
            let is_expected_binary={
                let path=entry.path().map_err(|e|format!("The Python setup archive contains an invalid path: {e}"))?;
                let mut components=path.components();
                matches!(components.next(),Some(Component::Normal(folder)) if folder.to_string_lossy().starts_with("uv-"))
                    &&matches!(components.next(),Some(Component::Normal(binary)) if binary=="uv")
                    &&components.next().is_none()
            };
            if is_expected_binary&&entry.header().entry_type().is_file(){
                let mut binary=Vec::new();entry.read_to_end(&mut binary).map_err(|e|format!("Could not extract the Python setup helper: {e}"))?;
                fs::write(&uv_path,&binary).map_err(|e|format!("Could not save the app-local Python setup helper: {e}"))?;
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&uv_path,fs::Permissions::from_mode(0o700)).map_err(|e|format!("Could not make the Python setup helper executable: {e}"))?;
                found=true;break;
            }
        }
        if !found{return Err("The verified Python setup archive did not contain its expected executable.".into());}
        uv_path
    };
    let python_root=runtime.join("python");fs::create_dir_all(&python_root).map_err(|e|format!("Could not prepare the app-local Python folder: {e}"))?;
    let mut install=tokio::process::Command::new(&uv);
    install.args(["python","install","-q","3.11"]).env("UV_PYTHON_INSTALL_DIR",&python_root);
    let output=install.output().await.map_err(|e|format!("Could not start the app-local Python setup: {e}"))?;
    if !output.status.success(){let detail=String::from_utf8_lossy(&output.stderr);return Err(format!("Could not provision Python 3.11 in Kotoba's user data folder. Check your internet connection and available disk space. {}",detail.chars().rev().take(800).collect::<String>().chars().rev().collect::<String>()));}
    let output=tokio::process::Command::new(&uv).args(["python","find","3.11"]).env("UV_PYTHON_INSTALL_DIR",&python_root).output().await
        .map_err(|e|format!("Could not locate the newly installed Python runtime: {e}"))?;
    if !output.status.success(){return Err("Python 3.11 was installed, but Kotoba could not locate it. Retry worker setup.".into());}
    let executable=PathBuf::from(String::from_utf8_lossy(&output.stdout).trim());
    if !executable.is_file(){return Err("The app-local Python runtime could not be verified. Retry worker setup.".into());}
    Ok(executable)
}
#[tauri::command]
fn worker_installed(engine:String)->Result<bool,String>{
    let (worker,_)=worker_details(&engine)?;Ok(worker_python(worker).is_file()&&worker_environment_ready(worker))
}
#[tauri::command]
fn worker_install_partial(engine:String)->Result<bool,String>{
    let (worker,_)=worker_details(&engine)?;
    let env=app_dir().join("workers").join(worker).join(".venv");
    Ok(env.exists()&&(env.join(".kotoba-installing").exists()||(!env.join(".kotoba-install-complete").is_file()&&!worker_environment_ready(worker))))
}
#[tauri::command]
fn pause_worker_install(engine:String,state:tauri::State<'_,InstallState>)->Result<String,String>{
    let (worker,_)=worker_details(&engine)?;
    let mut jobs=state.jobs.lock().map_err(|e|e.to_string())?;
    let Some(job)=jobs.get_mut(worker) else{return Err("No installation is running for this worker.".into());};
    job.cancelled.store(true,Ordering::SeqCst);
    if let Some(mut child)=job.child.take(){terminate_process_tree(&mut child);}
    Ok("Worker installation paused. Completed packages are retained.".into())
}
#[tauri::command]
async fn install_worker(engine:String,app:tauri::AppHandle,state:tauri::State<'_,InstallState>)->Result<String,String>{
    let (worker,_)=worker_details(&engine)?;
    let cancelled=Arc::new(AtomicBool::new(false));
    {
        let mut jobs=state.jobs.lock().map_err(|e|e.to_string())?;
        if jobs.contains_key(worker){return Err("This worker is already being installed.".into());}
        jobs.insert(worker.into(),InstallJob{cancelled:cancelled.clone(),child:None});
    }
    let result=async {
    let script=worker_manager_script(&app)?;
    #[cfg(windows)]
    let python=ensure_python311().await?;
    #[cfg(any(target_os="linux",target_os="macos"))]
    let python=ensure_python311().await?;
    #[cfg(not(any(windows,target_os="linux",target_os="macos")))]
    let python=PathBuf::from("python3.11");
    if cancelled.load(Ordering::SeqCst){return Err("Worker installation paused.".into());}
    let logs=app_dir().join("logs");fs::create_dir_all(&logs).map_err(|e|e.to_string())?;
    let log_path=logs.join(format!("{worker}-install.log"));
    let log=OpenOptions::new().create(true).append(true).open(&log_path).map_err(|e|e.to_string())?;
    let stdout=log.try_clone().map_err(|e|e.to_string())?;
    let mut command=Command::new(python);
    command.args([script.as_os_str(),std::ffi::OsStr::new("install"),std::ffi::OsStr::new(worker)])
        .stdin(Stdio::null()).stdout(Stdio::from(stdout)).stderr(Stdio::from(log));
    #[cfg(windows)]
    {use std::os::windows::process::CommandExt;command.creation_flags(0x08000000);}
    #[cfg(any(target_os="linux",target_os="macos"))]
    {use std::os::unix::process::CommandExt;command.process_group(0);}
    {
        let mut jobs=state.jobs.lock().map_err(|e|e.to_string())?;
        if cancelled.load(Ordering::SeqCst){return Err("Worker installation paused.".into());}
        let child=command.spawn().map_err(|e|format!("Could not start worker installation: {e}"))?;
        jobs.get_mut(worker).ok_or("Installation was stopped.")?.child=Some(child);
    }
    loop {
        if cancelled.load(Ordering::SeqCst){return Err("Worker installation paused.".into());}
        let status={
            let mut jobs=state.jobs.lock().map_err(|e|e.to_string())?;
            match jobs.get_mut(worker).and_then(|job|job.child.as_mut()){
                Some(child)=>child.try_wait().map_err(|e|e.to_string())?,
                None=>return Err("Worker installation paused.".into()),
            }
        };
        if let Some(status)=status{
            if status.success(){return Ok(format!("{worker} worker installed successfully."));}
            return Err(format!("Could not install {worker} worker ({status}). Log: {}\n{}",log_path.display(),worker_log_tail(&log_path)));
        }
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    }
    }.await;
    if let Ok(mut jobs)=state.jobs.lock(){
        if let Some(mut job)=jobs.remove(worker){if let Some(child)=job.child.as_mut(){if child.try_wait().ok().flatten().is_none(){terminate_process_tree(child);}}}
    }
    result
}
fn worker_directory(app:&tauri::AppHandle,engine:&str)->Result<PathBuf,String>{
    let mut candidates=Vec::new();
    if let Ok(resource)=app.path().resource_dir(){candidates.push(resource.join("workers").join(engine));}
    if let Ok(current)=std::env::current_dir(){candidates.push(current.join("workers").join(engine));}
    candidates.into_iter().find(|p|p.join("app.py").is_file()).ok_or_else(||format!("Bundled {engine} worker files were not found."))
}
fn worker_log_tail(path:&std::path::Path)->String{
    use std::io::{Read,Seek,SeekFrom};
    let Ok(mut file)=fs::File::open(path) else{return String::new();};
    let Ok(size)=file.metadata().map(|m|m.len()) else{return String::new();};
    if file.seek(SeekFrom::Start(size.saturating_sub(2000))).is_err(){return String::new();}
    let mut bytes=Vec::new();let _=file.read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes).trim().to_string()
}
#[tauri::command]
async fn start_worker(engine:String,app:tauri::AppHandle,state:tauri::State<'_,WorkerState>)->Result<String,String>{
    let (worker,port)=worker_details(&engine)?;
    let python=worker_python(worker);
    if !python.is_file(){return Err(format!("{worker} Python environment is missing. Follow docs/VOICE_WORKERS.md."));}
    if !worker_environment_ready(worker){return Err(format!("{worker} worker environment is incomplete. Choose Install worker in Voice Studio and try again."));}
    let other=if worker=="qwen"{"chatterbox"}else{"qwen"};
    let directory=worker_directory(&app,worker)?;
    let root=app_dir();
    let logs=root.join("logs");fs::create_dir_all(&logs).map_err(|e|e.to_string())?;
    let log_path=logs.join(format!("{worker}-worker.log"));
    let log=OpenOptions::new().create(true).append(true).open(&log_path).map_err(|e|format!("Could not open worker log {}: {e}",log_path.display()))?;
    let stdout=log.try_clone().map_err(|e|e.to_string())?;
    let port_arg=port.to_string();
    let mut command=Command::new(python);
    command.args(["-m","uvicorn","app:app","--host","127.0.0.1","--port"]).arg(port_arg)
        .current_dir(directory).env("KOTOBA_MODEL_ROOT",root.join("models"))
        .env("HF_HOME",root.join("huggingface")).env("KOTOBA_DEVICE",std::env::var("KOTOBA_DEVICE").unwrap_or_else(|_|"auto".into()))
        .stdin(Stdio::null()).stdout(Stdio::from(stdout)).stderr(Stdio::from(log));
    #[cfg(windows)]
    {use std::os::windows::process::CommandExt;command.creation_flags(0x08000000);}
    #[cfg(any(target_os="linux",target_os="macos"))]
    {use std::os::unix::process::CommandExt;command.process_group(0);}
    {
        let mut children=state.children.lock().map_err(|e|e.to_string())?;
        if let Some(mut previous)=children.remove(other){terminate_process_tree(&mut previous);}
        if let Some(child)=children.get_mut(worker){
            if child.try_wait().map_err(|e|e.to_string())?.is_none(){return Ok(format!("{worker} worker is already running."));}
            children.remove(worker);
        }
        let child=command.spawn().map_err(|e|format!("Could not start {worker} worker: {e}"))?;
        children.insert(worker.to_string(),child);
    }
    let client=Client::builder().timeout(std::time::Duration::from_secs(2)).build().map_err(|e|format!("Could not configure worker health check: {e}"))?;
    let health_url=format!("http://127.0.0.1:{port}/health");
    // Importing torch can take considerably longer than nine seconds, especially
    // on first launch on Linux. Do not kill a worker while it is still starting.
    let deadline=tokio::time::Instant::now()+std::time::Duration::from_secs(120);
    while tokio::time::Instant::now()<deadline{
        if let Ok(response)=client.get(&health_url).send().await{if response.status().is_success(){return Ok(format!("{worker} worker is ready on port {port}."));}}
        let exited={
            let mut children=state.children.lock().map_err(|e|e.to_string())?;
            let status=match children.get_mut(worker){Some(child)=>child.try_wait().map_err(|e|e.to_string())?,None=>return Err(format!("{worker} worker was stopped during startup."))};
            if status.is_some(){children.remove(worker);}
            status
        };
        if let Some(status)=exited{return Err(format!("{worker} worker exited ({status}). Log: {}\n{}",log_path.display(),worker_log_tail(&log_path)));}
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    if let Ok(mut children)=state.children.lock(){if let Some(mut child)=children.remove(worker){terminate_process_tree(&mut child);}}
    Err(format!("{worker} worker did not become healthy within 120 seconds on port {port}. Log: {}\n{}",log_path.display(),worker_log_tail(&log_path)))
}
#[tauri::command]
async fn stop_worker(engine:String,state:tauri::State<'_,WorkerState>)->Result<String,String>{
    let (worker,port)=worker_details(&engine)?;
    let mut child=state.children.lock().map_err(|e|e.to_string())?.remove(worker);
    let client=Client::builder().timeout(std::time::Duration::from_millis(700)).build().map_err(|e|e.to_string())?;
    let base=format!("http://127.0.0.1:{port}");
    let _=client.post(format!("{base}/shutdown")).send().await;
    let health_url=format!("{base}/health");
    let mut still_running=false;
    for _ in 0..15{
        still_running=client.get(&health_url).send().await.map(|r|r.status().is_success()).unwrap_or(false);
        if !still_running{break;}
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    if still_running{if let Some(ref mut process)=child{terminate_process_tree(process);}}
    for _ in 0..15{
        still_running=client.get(&health_url).send().await.map(|r|r.status().is_success()).unwrap_or(false);
        if !still_running{break;}
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    if still_running{return Err(format!("{worker} worker is still responding on port {port}; its process could not be stopped."));}
    if let Some(mut process)=child{terminate_process_tree(&mut process);}
    Ok(format!("{worker} worker stopped and verified."))
}
#[tauri::command]
async fn worker_health(engine:String)->Result<Value,String>{
    let (worker,port)=worker_details(&engine)?;
    let client=Client::builder().timeout(std::time::Duration::from_secs(3)).build().map_err(|e|format!("Could not configure worker health check: {e}"))?;
    let response=client.get(format!("http://127.0.0.1:{port}/health")).send().await.map_err(|_|format!("{worker} worker is not running."))?;
    if !response.status().is_success(){return Err(format!("{worker} worker health returned {}.",response.status()));}
    response.json::<Value>().await.map_err(|e|format!("Invalid {worker} health response: {e}"))
}
#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct ChatSave{id:String,title:String,language_code:String,learner_level:String,messages:Value}
#[tauri::command]
fn save_chat(chat:ChatSave,state:tauri::State<AppState>)->Result<(),String>{
    state.db.lock().map_err(|e|e.to_string())?.execute("INSERT INTO chats(id,title,language,level,messages,updated_at) VALUES(?1,?2,?3,?4,?5,datetime('now')) ON CONFLICT(id) DO UPDATE SET language=excluded.language,level=excluded.level,messages=excluded.messages,updated_at=datetime('now')",params![chat.id,chat.title,chat.language_code,chat.learner_level,chat.messages.to_string()]).map_err(|e|e.to_string())?;Ok(())
}
#[tauri::command]
fn list_chats(state:tauri::State<AppState>)->Result<Vec<Value>,String>{
    let db=state.db.lock().map_err(|e|e.to_string())?;let mut stmt=db.prepare("SELECT id,title,language,level,updated_at FROM chats ORDER BY updated_at DESC").map_err(|e|e.to_string())?;
    let rows=stmt.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"language":r.get::<_,String>(2)?,"level":r.get::<_,String>(3)?,"updated_at":r.get::<_,String>(4)?}))).map_err(|e|e.to_string())?;
    rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}
#[tauri::command]
fn delete_chat(id:String,state:tauri::State<AppState>)->Result<(),String>{
    state.db.lock().map_err(|e|e.to_string())?.execute("DELETE FROM chats WHERE id=?1",[id]).map_err(|e|format!("Could not delete conversation: {e}"))?;Ok(())
}
#[tauri::command]
fn delete_all_chats(state:tauri::State<AppState>)->Result<u64,String>{
    let removed=state.db.lock().map_err(|e|e.to_string())?.execute("DELETE FROM chats",[]).map_err(|e|format!("Could not clear conversation history: {e}"))?;
    Ok(removed as u64)
}
#[tauri::command]
fn load_chat(id:String,state:tauri::State<AppState>)->Result<Value,String>{
    let db=state.db.lock().map_err(|e|e.to_string())?;
    let (chat_id,title,language,level,messages,updated_at):(String,String,String,String,String,String)=db.query_row("SELECT id,title,language,level,messages,updated_at FROM chats WHERE id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(|e|e.to_string())?;
    let messages=serde_json::from_str::<Value>(&messages).map_err(|e|format!("Saved conversation is invalid JSON: {e}"))?;
    Ok(json!({"id":chat_id,"title":title,"language":language,"level":level,"messages":messages,"updated_at":updated_at}))
}
fn initialize_database(db:&Connection)->Result<(),String>{
    db.execute_batch("PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,title TEXT,language TEXT,level TEXT,messages TEXT,updated_at TEXT);
        CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE INDEX IF NOT EXISTS idx_chats_updated_at ON chats(updated_at DESC);
        CREATE TABLE IF NOT EXISTS learning_items(id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('vocabulary','grammar','kanji')),data TEXT NOT NULL,learned INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE INDEX IF NOT EXISTS idx_learning_kind ON learning_items(kind,updated_at DESC);
        CREATE TABLE IF NOT EXISTS learning_schedules(card_id TEXT PRIMARY KEY REFERENCES learning_items(id) ON DELETE CASCADE,schedule_json TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS learning_review_log(id INTEGER PRIMARY KEY AUTOINCREMENT,card_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,review_time TEXT NOT NULL,rating INTEGER NOT NULL,review_json TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS idx_learning_review_card_time ON learning_review_log(card_id,review_time DESC);
        CREATE TABLE IF NOT EXISTS study_days(day TEXT PRIMARY KEY,study_seconds INTEGER NOT NULL DEFAULT 0,speaking_seconds INTEGER NOT NULL DEFAULT 0,listening_seconds INTEGER NOT NULL DEFAULT 0);
        INSERT OR IGNORE INTO schema_migrations(version) VALUES(1);
        INSERT OR IGNORE INTO schema_migrations(version) VALUES(2);
        INSERT OR IGNORE INTO schema_migrations(version) VALUES(3);
        INSERT OR IGNORE INTO schema_migrations(version) VALUES(4);")
        .map_err(|e|format!("Initialize database: {e}"))
}
#[derive(Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
struct LearningItem{id:String,kind:String,data:Value,learned:bool,#[serde(default,skip_serializing_if="Option::is_none")]schedule:Option<Value>}
#[derive(Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
struct LearningExport { format_version:u32, kind:String, entries:Vec<LearningItem> }
fn valid_learning_kind(kind:&str)->bool{matches!(kind,"vocabulary"|"grammar"|"kanji")}
#[tauri::command]
fn list_learning_items(kind:String,state:tauri::State<AppState>)->Result<Vec<Value>,String>{
    if !valid_learning_kind(&kind){return Err("Unknown learning category.".into());}
    let db=state.db.lock().map_err(|e|e.to_string())?;
    let mut stmt=db.prepare("SELECT i.id,i.kind,i.data,i.learned,i.updated_at,s.schedule_json FROM learning_items i LEFT JOIN learning_schedules s ON s.card_id=i.id WHERE i.kind=?1 ORDER BY i.updated_at DESC").map_err(|e|e.to_string())?;
    let rows=stmt.query_map([kind],|r|{
        let data:String=r.get(2)?;
        let parsed=serde_json::from_str::<Value>(&data).map_err(|e|rusqlite::Error::FromSqlConversionFailure(2,rusqlite::types::Type::Text,Box::new(e)))?;
        let schedule_text:Option<String>=r.get(5)?;
        let schedule=schedule_text.map(|value|serde_json::from_str::<Value>(&value).map_err(|e|rusqlite::Error::FromSqlConversionFailure(5,rusqlite::types::Type::Text,Box::new(e)))).transpose()?;
        Ok(json!({"id":r.get::<_,String>(0)?,"kind":r.get::<_,String>(1)?,"data":parsed,"learned":r.get::<_,bool>(3)?,"updatedAt":r.get::<_,String>(4)?,"schedule":schedule}))
    }).map_err(|e|e.to_string())?;
    rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}
#[tauri::command]
fn save_learning_item(item:LearningItem,state:tauri::State<AppState>)->Result<(),String>{
    if !valid_learning_kind(&item.kind)||!item.data.is_object(){return Err("Learning entry must have a valid category and object data.".into());}
    let db=state.db.lock().map_err(|e|e.to_string())?;
    db.execute("INSERT INTO learning_items(id,kind,data,learned,updated_at) VALUES(?1,?2,?3,?4,datetime('now')) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,data=excluded.data,learned=excluded.learned,updated_at=datetime('now')",params![item.id,item.kind,item.data.to_string(),item.learned]).map_err(|e|e.to_string())?;
    if let Some(schedule)=item.schedule.filter(Value::is_object){db.execute("INSERT INTO learning_schedules(card_id,schedule_json,updated_at) VALUES(?1,?2,datetime('now')) ON CONFLICT(card_id) DO UPDATE SET schedule_json=excluded.schedule_json,updated_at=datetime('now')",params![item.id,schedule.to_string()]).map_err(|e|format!("Could not import the FSRS schedule: {e}"))?;}
    Ok(())
}
#[tauri::command]
fn add_dictionary_entries(kind:String,entries:Vec<LearningItem>,state:tauri::State<AppState>)->Result<Value,String>{
    if !valid_learning_kind(&kind){return Err("Unknown learning category.".into());}
    if entries.is_empty()||entries.len()>4000{return Err("The selected JLPT level has an invalid number of entries.".into());}
    let expected_prefix=format!("openjlpt-{kind}-");
    if entries.iter().any(|item|item.kind!=kind||item.data.is_null()||!item.data.is_object()||item.id.len()>128||!item.id.starts_with(&expected_prefix)){return Err("The bundled dictionary entries do not match the selected category.".into());}
    let mut db=state.db.lock().map_err(|e|e.to_string())?;
    let tx=db.transaction().map_err(|e|e.to_string())?;
    let mut created=0u64;let mut already_present=0u64;
    for item in &entries{
        let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM learning_items WHERE id=?1)",[&item.id],|row|row.get(0)).map_err(|e|e.to_string())?;
        if exists{already_present+=1;}else{created+=1;}
        tx.execute("INSERT INTO learning_items(id,kind,data,learned,updated_at) VALUES(?1,?2,?3,0,datetime('now')) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=datetime('now')",params![item.id,item.kind,item.data.to_string()]).map_err(|e|format!("Could not add dictionary entry: {e}"))?;
    }
    tx.commit().map_err(|e|format!("Could not finish adding dictionary entries: {e}"))?;
    Ok(json!({"created":created,"alreadyPresent":already_present}))
}
#[tauri::command]
fn review_learning_card(id:String,kind:String,schedule:Value,revlog:Value,state:tauri::State<AppState>)->Result<(),String>{
    if !valid_learning_kind(&kind)||!schedule.is_object()||!revlog.is_object(){return Err("Invalid spaced-repetition review data.".into());}
    let review_time=revlog["reviewTime"].as_str().ok_or("Review record is missing its timestamp.")?;
    let rating=revlog["rating"].as_i64().ok_or("Review record is missing its rating.")?;
    if !(1..=4).contains(&rating){return Err("Review rating must be between 1 and 4.".into());}
    let db=state.db.lock().map_err(|e|e.to_string())?;
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM learning_items WHERE id=?1 AND kind=?2)",params![id,kind],|row|row.get(0)).map_err(|e|e.to_string())?;
    if !exists{return Err("This study card no longer exists.".into());}
    let tx=db.unchecked_transaction().map_err(|e|e.to_string())?;
    tx.execute("INSERT INTO learning_schedules(card_id,schedule_json,updated_at) VALUES(?1,?2,datetime('now')) ON CONFLICT(card_id) DO UPDATE SET schedule_json=excluded.schedule_json,updated_at=datetime('now')",params![id,schedule.to_string()]).map_err(|e|format!("Could not save the FSRS schedule: {e}"))?;
    tx.execute("INSERT INTO learning_review_log(card_id,review_time,rating,review_json) VALUES(?1,?2,?3,?4)",params![id,review_time,rating,revlog.to_string()]).map_err(|e|format!("Could not save the review history: {e}"))?;
    tx.commit().map_err(|e|format!("Could not finish the review: {e}"))?;
    Ok(())
}
#[tauri::command]
fn delete_learning_item(id:String,kind:String,state:tauri::State<AppState>)->Result<(),String>{
    if !valid_learning_kind(&kind){return Err("Unknown learning category.".into());}
    state.db.lock().map_err(|e|e.to_string())?.execute("DELETE FROM learning_items WHERE id=?1 AND kind=?2",params![id,kind]).map_err(|e|e.to_string())?;Ok(())
}
#[tauri::command]
fn delete_all_learning_items(kind:String,state:tauri::State<AppState>)->Result<u64,String>{
    if !valid_learning_kind(&kind){return Err("Unknown learning category.".into());}
    let removed=state.db.lock().map_err(|e|e.to_string())?.execute("DELETE FROM learning_items WHERE kind=?1",[kind]).map_err(|e|format!("Could not clear learning entries: {e}"))?;
    Ok(removed as u64)
}
#[tauri::command]
fn export_learning_items(kind:String,file_path:String,state:tauri::State<AppState>)->Result<String,String>{
    if !valid_learning_kind(&kind){return Err("Unknown learning category.".into());}
    let path=PathBuf::from(&file_path);if !path.is_absolute()||!path.extension().and_then(|ext|ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("json")){return Err("Choose an absolute JSON file path.".into());}
    let db=state.db.lock().map_err(|e|e.to_string())?;let mut statement=db.prepare("SELECT i.id,i.kind,i.data,i.learned,s.schedule_json FROM learning_items i LEFT JOIN learning_schedules s ON s.card_id=i.id WHERE i.kind=?1 ORDER BY i.updated_at DESC").map_err(|e|e.to_string())?;
    let rows=statement.query_map([&kind],|row|{let data:String=row.get(2)?;let data=serde_json::from_str(&data).map_err(|error|rusqlite::Error::FromSqlConversionFailure(2,rusqlite::types::Type::Text,Box::new(error)))?;let schedule:String=row.get::<_,Option<String>>(4)?.unwrap_or_default();let schedule=if schedule.is_empty(){None}else{Some(serde_json::from_str(&schedule).map_err(|error|rusqlite::Error::FromSqlConversionFailure(4,rusqlite::types::Type::Text,Box::new(error)))?)};Ok(LearningItem{id:row.get(0)?,kind:row.get(1)?,data,learned:row.get(3)?,schedule})}).map_err(|e|e.to_string())?;
    let entries=rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let payload=LearningExport{format_version:1,kind,entries};let bytes=serde_json::to_vec_pretty(&payload).map_err(|e|e.to_string())?;
    if bytes.len()>20_000_000{return Err("Learning export exceeds the 20 MB size limit.".into());}
    fs::write(&path,bytes).map_err(|e|format!("Could not write learning export: {e}"))?;Ok(path.to_string_lossy().to_string())
}
#[tauri::command]
fn valid_jlpt_filter(level:&str)->bool{matches!(level,"all"|"N5"|"N4"|"N3"|"N2"|"N1")}
fn normalize_jlpt_label(value:&str)->String{let compact:String=value.trim().to_ascii_uppercase().chars().filter(|ch|ch.is_ascii_alphanumeric()).collect();compact.strip_prefix("JLPT").unwrap_or(&compact).to_string()}
fn matches_jlpt_filter(value:&str,filter:&str)->bool{filter=="all"||normalize_jlpt_label(value)==filter}
#[tauri::command]
fn import_learning_items(kind:String,file_path:String,jlpt_level:String,state:tauri::State<AppState>)->Result<u64,String>{
    if !valid_learning_kind(&kind){return Err("Unknown learning category.".into());}
    if !valid_jlpt_filter(&jlpt_level){return Err("Choose All levels or a JLPT level from N5 to N1.".into());}
    let path=PathBuf::from(&file_path);if !path.is_absolute()||!path.is_file(){return Err("Choose an existing learning export file.".into());}
    let metadata=fs::metadata(&path).map_err(|e|e.to_string())?;if metadata.len()==0||metadata.len()>20_000_000{return Err("Learning import is empty or exceeds the 20 MB size limit.".into());}
    let payload:LearningExport=serde_json::from_slice(&fs::read(path).map_err(|e|e.to_string())?).map_err(|e|format!("Invalid learning export JSON: {e}"))?;
    if payload.format_version!=1||payload.kind!=kind{return Err("This export is for a different Kotoba learning category or format.".into());}
    if payload.entries.len()>20_000{return Err("Learning import exceeds the 20,000-entry limit.".into());}
    if payload.entries.iter().any(|item|item.kind!=kind||item.id.is_empty()||item.id.len()>128||!item.data.is_object()||item.schedule.as_ref().is_some_and(|schedule|!schedule.is_object())){return Err("Learning export contains an invalid entry.".into());}
    let entries:Vec<_>=payload.entries.iter().filter(|item|matches_jlpt_filter(item.data["jlpt"].as_str().unwrap_or(""),&jlpt_level)).collect();
    if entries.is_empty(){return Err(if jlpt_level=="all"{"This file contains no learning entries.".into()}else{format!("No entries marked {jlpt_level} were found. This filter only imports entries that include a matching JLPT level.")});}
    let mut db=state.db.lock().map_err(|e|e.to_string())?;let tx=db.transaction().map_err(|e|e.to_string())?;
    for item in &entries{tx.execute("INSERT INTO learning_items(id,kind,data,learned,updated_at) VALUES(?1,?2,?3,?4,datetime('now')) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,data=excluded.data,learned=excluded.learned,updated_at=datetime('now')",params![item.id,item.kind,item.data.to_string(),item.learned]).map_err(|e|format!("Could not import learning entry: {e}"))?;if let Some(schedule)=&item.schedule{tx.execute("INSERT INTO learning_schedules(card_id,schedule_json,updated_at) VALUES(?1,?2,datetime('now')) ON CONFLICT(card_id) DO UPDATE SET schedule_json=excluded.schedule_json,updated_at=datetime('now')",params![item.id,schedule.to_string()]).map_err(|e|format!("Could not import FSRS schedule: {e}"))?;}}
    tx.commit().map_err(|e|format!("Could not finish learning import: {e}"))?;Ok(entries.len() as u64)
}
fn parse_delimited_line(line:&str,delimiter:char)->Vec<String>{
    let mut fields=Vec::new();let mut field=String::new();let mut chars=line.chars().peekable();let mut quoted=false;
    while let Some(ch)=chars.next(){if ch=='"'{if quoted&&chars.peek()==Some(&'"'){field.push('"');chars.next();}else{quoted=!quoted;}}else if ch==delimiter&&!quoted{fields.push(field.trim().to_string());field.clear();}else{field.push(ch);}}
    fields.push(field.trim().to_string());fields
}
fn learning_text_fields(kind:&str)->&'static [&'static str]{match kind{
    "vocabulary"=>&["word","reading","meaning","partOfSpeech","example","exampleTranslation","jlpt","notes"],
    "grammar"=>&["structure","meaning","explanation","jlpt","example","translation","similar","commonMistakes"],
    "kanji"=>&["character","onyomi","kunyomi","meanings","exampleWords","exampleSentence","jlpt","strokeCount","notes"],
    _=>&[],
}}
fn learning_text_key(kind:&str,heading:&str)->String{
    let normalized:String=heading.trim().to_ascii_lowercase().chars().filter(|ch|ch.is_ascii_alphanumeric()).collect();
    if matches!(normalized.as_str(),"learned"|"learnedstatus"){return "learned".into();}
    let key=match normalized.as_str(){
        "word"|"term"|"japanese"|"vocabulary"=>"word","reading"|"kana"|"furigana"=>"reading","meaning"|"definition"|"english"=>"meaning","partofspeech"|"pos"=>"partOfSpeech",
        "structure"|"pattern"|"grammar"=>"structure","explanation"=>"explanation","example"|"examplesentence"=>if kind=="kanji"{"exampleSentence"}else{"example"},"exampletranslation"|"translation"=>if kind=="vocabulary"{"exampleTranslation"}else{"translation"},
        "character"|"kanji"|"literal"=>"character","onyomi"=>"onyomi","kunyomi"=>"kunyomi","meanings"=>"meanings","examplewords"=>"exampleWords","strokecount"|"strokes"=>"strokeCount",
        "jlpt"|"level"=>"jlpt","notes"|"note"=>"notes","similar"|"similargrammar"=>"similar","commonmistakes"=>"commonMistakes",_=>""};
    if learning_text_fields(kind).contains(&key){format!("field:{key}")}else{String::new()}
}
fn escape_text_cell(value:&str)->String{value.replace('\\',"\\\\").replace('\t',"\\t").replace('\n',"\\n").replace('\r',"\\r")}
fn unescape_text_cell(value:&str)->String{let mut out=String::new();let mut chars=value.chars();while let Some(ch)=chars.next(){if ch=='\\'{match chars.next(){Some('t')=>out.push('\t'),Some('n')=>out.push('\n'),Some('r')=>out.push('\r'),Some('\\')=>out.push('\\'),Some(other)=>{out.push('\\');out.push(other)},None=>out.push('\\')}}else{out.push(ch);}}out}
#[tauri::command]
fn export_text_learning(kind:String,file_path:String,state:tauri::State<AppState>)->Result<String,String>{
    if !valid_learning_kind(&kind){return Err("Choose Vocabulary, Grammar, or Kanji before exporting.".into());}
    let path=PathBuf::from(file_path);if !path.is_absolute()||!path.extension().and_then(|ext|ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("txt")){return Err("Choose an absolute .txt file path.".into());}
    let db=state.db.lock().map_err(|e|e.to_string())?;let mut statement=db.prepare("SELECT data,learned FROM learning_items WHERE kind=?1 ORDER BY updated_at DESC").map_err(|e|e.to_string())?;
    let rows=statement.query_map([&kind],|row|{let data:String=row.get(0)?;let data=serde_json::from_str::<Value>(&data).map_err(|error|rusqlite::Error::FromSqlConversionFailure(0,rusqlite::types::Type::Text,Box::new(error)))?;Ok((data,row.get::<_,bool>(1)?))}).map_err(|e|e.to_string())?;
    let rows=rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let fields=learning_text_fields(&kind);let mut output=format!("# Kotoba text format v1; kind={kind}\n{}\n",[fields.to_vec(),vec!["learned"]].concat().join("\t"));
    for (data,learned) in rows{let mut cells=fields.iter().map(|field|escape_text_cell(data[*field].as_str().unwrap_or(""))).collect::<Vec<_>>();cells.push(learned.to_string());output.push_str(&cells.join("\t"));output.push('\n');}
    if output.len()>20_000_000{return Err("Text export exceeds the 20 MB size limit.".into());}
    fs::write(&path,output).map_err(|e|format!("Could not export text learning file: {e}"))?;Ok(path.to_string_lossy().to_string())
}
fn is_japanese_reading(s:&str)->bool{!s.is_empty()&&s.chars().all(|c|matches!(c,'ぁ'..='ゖ'|'ァ'..='ヺ'|'ー'|'・'|' '))}
fn learning_header_index(headers:&[String],names:&[&str])->Option<usize>{headers.iter().position(|header|{let normalized:String=header.trim().to_ascii_lowercase().chars().filter(|c|!matches!(c,' '| '_'|'-')).collect();names.iter().any(|name|normalized==*name)})}
fn plain_text_learning_row(kind:&str,fields:&[String],headers:Option<&[String]>,index:usize)->Option<Value>{
    let (word_i,reading_i,meaning_i,example_i,level_i)=if let Some(h)=headers{(learning_header_index(h,&["word","term","japanese","kanji","kpair","vocabulary","grammar","structure","pattern"]),learning_header_index(h,&["reading","kana","furigana"]),learning_header_index(h,&["meaning","definition","english","translation"]),learning_header_index(h,&["example","sentence"]),learning_header_index(h,&["jlpt","level"]))}else{(None,None,None,None,None)};
    let get=|i:Option<usize>|i.and_then(|i|fields.get(i)).filter(|v|!v.trim().is_empty()).cloned().unwrap_or_default();
    let (word,reading,meaning,example,jlpt)=if headers.is_some(){(get(word_i),get(reading_i),get(meaning_i),get(example_i),get(level_i))}else{
        let word=fields.first().cloned().unwrap_or_default();let second=fields.get(1).cloned().unwrap_or_default();let third=fields.get(2).cloned().unwrap_or_default();
        if is_japanese_reading(&second){(word,second,third,fields.get(3).cloned().unwrap_or_default(),String::new())}else{(word,String::new(),second,third,String::new())}
    };
    let mut word=word.trim().to_string();let mut reading=reading.trim().to_string();
    if let Some((open,opening))=word.char_indices().find(|(_,ch)|*ch=='('||*ch=='（'){let close=if opening=='（'{'）'}else{')'};let inner=open+opening.len_utf8();if let Some(offset)=word[inner..].find(close){let end=inner+offset;if reading.is_empty(){reading=word[inner..end].trim().to_string();}word.truncate(open);}}
    if word.is_empty()||word.starts_with('#')||word.len()>500{return None;}
    let (kind,data)=match kind{
        "vocabulary"=>{let mut d=serde_json::Map::new();d.insert("word".into(),json!(word));d.insert("reading".into(),json!(reading));d.insert("meaning".into(),json!(meaning));d.insert("partOfSpeech".into(),json!(""));d.insert("example".into(),json!(example));d.insert("exampleTranslation".into(),json!(""));d.insert("jlpt".into(),json!(jlpt));d.insert("notes".into(),json!("Imported from text file"));("vocabulary",d)},
        "grammar"=>{let mut d=serde_json::Map::new();d.insert("structure".into(),json!(word));d.insert("meaning".into(),json!(meaning));d.insert("explanation".into(),json!(""));d.insert("jlpt".into(),json!(jlpt));d.insert("example".into(),json!(example));d.insert("translation".into(),json!(""));d.insert("similar".into(),json!(""));d.insert("commonMistakes".into(),json!(""));("grammar",d)},
        "kanji"=>{let mut d=serde_json::Map::new();d.insert("character".into(),json!(word.chars().next()?.to_string()));d.insert("onyomi".into(),json!(""));d.insert("kunyomi".into(),json!(reading));d.insert("meanings".into(),json!(meaning));d.insert("exampleWords".into(),json!(example));d.insert("exampleSentence".into(),json!(""));d.insert("jlpt".into(),json!(jlpt));d.insert("strokeCount".into(),json!(""));d.insert("notes".into(),json!("Imported from text file"));("kanji",d)},
        _=>return None,
    };
    Some(json!({"id":format!("text-{kind}-{index}-{}",word.chars().take(24).collect::<String>()),"kind":kind,"data":Value::Object(data),"learned":false}))
}
#[tauri::command]
fn import_text_learning(kind:String,file_path:String,jlpt_level:String,state:tauri::State<AppState>)->Result<u64,String>{
    if !valid_learning_kind(&kind){return Err("Choose Vocabulary, Grammar, or Kanji before importing.".into());}
    if !valid_jlpt_filter(&jlpt_level){return Err("Choose All levels or a JLPT level from N5 to N1.".into());}
    let path=PathBuf::from(&file_path);if !path.is_absolute()||!path.is_file()||!path.extension().and_then(|ext|ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("txt")){return Err("Choose an existing .txt learning file.".into());}
    let metadata=fs::metadata(&path).map_err(|e|e.to_string())?;if metadata.len()==0||metadata.len()>20_000_000{return Err("Text import is empty or exceeds the 20 MB limit.".into());}
    let content=fs::read_to_string(&path).map_err(|_|"Learning file must be UTF-8 text.".to_string())?;
    let content=content.trim_start_matches('\u{feff}');let lines:Vec<&str>=content.lines().collect();
    let delimiter=if lines.iter().take(10).any(|line|line.contains('\t')){'\t'}else if lines.iter().take(10).any(|line|line.contains(',')){','}else{'\n'};
    let mut entries=Vec::new();
    if delimiter=='\n'{for (i,line) in lines.iter().enumerate(){let value=line.trim();if value.is_empty()||value.starts_with('#')||value.starts_with("//"){continue;}if let Some(entry)=plain_text_learning_row(&kind,&[value.to_string()],None,i){entries.push(entry);}}}
    else{
        let rows:Vec<Vec<String>>=lines.iter().filter(|line|!line.trim().is_empty()&&!line.trim_start().starts_with('#')).map(|line|parse_delimited_line(line,delimiter)).collect();
        let headers=rows.first().filter(|row|row.iter().any(|cell|matches!(cell.trim().to_ascii_lowercase().as_str(),"word"|"term"|"japanese"|"kanji"|"reading"|"kana"|"meaning"|"definition"|"english"|"grammar"|"structure"|"pattern"))).cloned();
        if let Some(headers)=headers{
            let fields=learning_text_fields(&kind);
            for row in rows.iter().skip(1){
                let mut data=serde_json::Map::new();for field in fields{data.insert((*field).into(),json!(""));}
                let mut learned=false;
                for (index,heading) in headers.iter().enumerate(){let key=learning_text_key(&kind,heading);if key=="learned"{learned=row.get(index).is_some_and(|value|matches!(value.trim().to_ascii_lowercase().as_str(),"true"|"1"|"yes"));}else if let Some(key)=key.strip_prefix("field:"){if let Some(value)=row.get(index){data.insert(key.to_string(),json!(unescape_text_cell(value)));}}}
                let primary=match kind.as_str(){"vocabulary"=>data.get("word"),"grammar"=>data.get("structure"),_=>data.get("character")};
                if primary.and_then(Value::as_str).is_some_and(|value|!value.trim().is_empty()){
                    let data=Value::Object(data);let encoded=data.to_string();let digest=sha2::Sha256::digest(encoded.as_bytes());
                    entries.push(json!({"id":format!("text-{kind}-{:x}",digest),"kind":kind,"data":data,"learned":learned}));
                }
            }
        }else{for (i,row) in rows.iter().enumerate(){if let Some(entry)=plain_text_learning_row(&kind,row,None,i){entries.push(entry);}}}
    }
    entries.retain(|entry|matches_jlpt_filter(entry["data"]["jlpt"].as_str().unwrap_or(""),&jlpt_level));
    if entries.is_empty(){return Err(if jlpt_level=="all"{format!("No {kind} entries were found. Use one Japanese entry per line or a tab-delimited text file with a header row.")}else{format!("No entries marked {jlpt_level} were found. This filter only imports entries that include a matching JLPT level.")});}
    if entries.len()>20_000{return Err("Text import exceeds the 20,000-entry limit.".into());}
    let mut db=state.db.lock().map_err(|e|e.to_string())?;let tx=db.transaction().map_err(|e|e.to_string())?;
    let mut imported=0u64;for value in &entries{imported+=tx.execute("INSERT INTO learning_items(id,kind,data,learned,updated_at) VALUES(?1,?2,?3,?4,datetime('now')) ON CONFLICT(id) DO NOTHING",params![value["id"].as_str().unwrap_or(""),kind,value["data"].to_string(),value["learned"].as_bool().unwrap_or(false)]).map_err(|e|format!("Could not import text entries: {e}"))? as u64;}
    tx.commit().map_err(|e|format!("Could not finish text import: {e}"))?;Ok(imported)
}
#[tauri::command]
fn record_study_time(day:String,seconds:u32,category:String,state:tauri::State<AppState>)->Result<(),String>{
    if day.len()!=10||!day.chars().enumerate().all(|(index,ch)|if index==4||index==7{ch=='-'}else{ch.is_ascii_digit()}){return Err("Study date must use YYYY-MM-DD format.".into());}
    if !(1..=30).contains(&seconds)||!matches!(category.as_str(),"study"|"speaking"|"listening"){return Err("Study activity has an invalid duration or category.".into());}
    let (study,speaking,listening)=match category.as_str(){"speaking"=>(0,seconds,0),"listening"=>(0,0,seconds),_=>(seconds,0,0)};
    state.db.lock().map_err(|e|e.to_string())?.execute("INSERT INTO study_days(day,study_seconds,speaking_seconds,listening_seconds) VALUES(?1,?2,?3,?4) ON CONFLICT(day) DO UPDATE SET study_seconds=study_seconds+excluded.study_seconds,speaking_seconds=speaking_seconds+excluded.speaking_seconds,listening_seconds=listening_seconds+excluded.listening_seconds",params![day,study,speaking,listening]).map_err(|e|format!("Could not record study activity: {e}"))?;Ok(())
}
#[tauri::command]
fn get_study_progress(today:String,state:tauri::State<AppState>)->Result<Value,String>{
    if today.len()!=10||!today.chars().enumerate().all(|(index,ch)|if index==4||index==7{ch=='-'}else{ch.is_ascii_digit()}){return Err("Study date must use YYYY-MM-DD format.".into());}
    let db=state.db.lock().map_err(|e|e.to_string())?;
    let (study_seconds,speaking_seconds,listening_seconds):(i64,i64,i64)=db.query_row("SELECT COALESCE(SUM(study_seconds),0),COALESCE(SUM(speaking_seconds),0),COALESCE(SUM(listening_seconds),0) FROM study_days",[],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).map_err(|e|e.to_string())?;
    let mut streak_day:String=db.query_row("SELECT CASE WHEN EXISTS(SELECT 1 FROM study_days WHERE day=?1) THEN ?1 ELSE date(?1,'-1 day') END",[&today],|row|row.get(0)).map_err(|e|e.to_string())?;
    let mut streak_days=0u32;
    for _ in 0..3660{let present:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM study_days WHERE day=?1)",[&streak_day],|row|row.get(0)).map_err(|e|e.to_string())?;if !present{break;}streak_days+=1;streak_day=db.query_row("SELECT date(?1,'-1 day')",[streak_day],|row|row.get(0)).map_err(|e|e.to_string())?;}
    let mut daily=Vec::new();
    for offset in (0..7).rev(){let day:String=db.query_row("SELECT date(?1,?2)",params![today,format!("-{offset} days")],|row|row.get(0)).map_err(|e|e.to_string())?;let (study,speaking,listening):(i64,i64,i64)=db.query_row("SELECT COALESCE(SUM(study_seconds),0),COALESCE(SUM(speaking_seconds),0),COALESCE(SUM(listening_seconds),0) FROM study_days WHERE day=?1",[&day],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).map_err(|e|e.to_string())?;daily.push(json!({"day":day,"studySeconds":study,"speakingSeconds":speaking,"listeningSeconds":listening,"totalSeconds":study+speaking+listening}));}
    Ok(json!({"studySeconds":study_seconds,"speakingSeconds":speaking_seconds,"listeningSeconds":listening_seconds,"streakDays":streak_days,"daily":daily}))
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct VoiceReference{id:String,name:String}
fn valid_reference_id(id:&str)->bool{id.len()>=12&&id.len()<=40&&id.chars().all(|c|c.is_ascii_hexdigit())}
fn voice_reference_path(id:&str)->Result<PathBuf,String>{
    if !valid_reference_id(id){return Err("Invalid reference audio identifier.".into());}
    let root=app_dir().join("voice-references");
    let entries=fs::read_dir(&root).map_err(|_|"Reference audio file was not found. Re-import the clip in Character studio.".to_string())?;
    for entry in entries.flatten(){
        let path=entry.path();
        if entry.file_type().map(|t|t.is_file()).unwrap_or(false)&&path.file_stem().and_then(|s|s.to_str())==Some(id){return Ok(path);}
    }
    Err("Reference audio file was not found. Re-import the clip in Character studio.".into())
}
#[tauri::command]
fn import_voice_reference(source_path:String)->Result<VoiceReference,String>{
    let source=PathBuf::from(source_path);
    if !source.is_absolute()||!source.is_file(){return Err("Choose an existing audio file.".into());}
    let ext=source.extension().and_then(|x|x.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(),"wav"|"flac"|"ogg"){return Err("Choose a WAV, FLAC, or OGG audio file. WAV is recommended.".into());}
    let metadata=fs::metadata(&source).map_err(|e|format!("Could not read reference audio: {e}"))?;
    if metadata.len()==0||metadata.len()>50_000_000{return Err("Reference audio must be smaller than 50 MB and not empty.".into());}
    let directory=app_dir().join("voice-references");fs::create_dir_all(&directory).map_err(|e|format!("Could not create voice reference storage: {e}"))?;
    let timestamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos();
    let id=format!("{:x}{:x}",timestamp,std::process::id());
    let destination=directory.join(format!("{id}.{ext}"));
    fs::copy(&source,&destination).map_err(|e|format!("Could not import reference audio: {e}"))?;
    let name=source.file_name().and_then(|x|x.to_str()).unwrap_or("reference audio").to_string();
    Ok(VoiceReference{id,name})
}
#[tauri::command]
fn read_character_avatar(source_path:String)->Result<String,String>{
    let source=PathBuf::from(source_path);
    if !source.is_absolute()||!source.is_file(){return Err("Choose an existing image file.".into());}
    let metadata=fs::metadata(&source).map_err(|e|format!("Could not read character image: {e}"))?;
    if metadata.len()==0||metadata.len()>2_000_000{return Err("Character image must be smaller than 2 MB and not empty.".into());}
    let bytes=fs::read(&source).map_err(|e|format!("Could not read character image: {e}"))?;
    let mime=if bytes.starts_with(b"\x89PNG\r\n\x1a\n"){"image/png"}
        else if bytes.starts_with(b"\xff\xd8\xff"){"image/jpeg"}
        else if bytes.starts_with(b"GIF87a")||bytes.starts_with(b"GIF89a"){"image/gif"}
        else if bytes.len()>=12 && &bytes[..4]==b"RIFF" && &bytes[8..12]==b"WEBP"{"image/webp"}
        else{return Err("Use a valid PNG, JPG, GIF, or WebP image.".into());};
    Ok(format!("data:{mime};base64,{}",base64::engine::general_purpose::STANDARD.encode(bytes)))
}
#[tauri::command]
fn export_character(character:Value,file_path:String)->Result<String,String>{
    let path=PathBuf::from(file_path);
    if !path.is_absolute()||!path.extension().and_then(|ext|ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("json")){return Err("Choose an absolute JSON file path for the character export.".into());}
    validate_character(&character)?;
    let mut portable=character.clone();
    if let Some(object)=portable.as_object_mut(){object.remove("id");object.remove("reference_audio_id");object.remove("reference_audio_name");object.remove("reference_audio_text");}
    let payload=json!({"format":"kotoba-character","format_version":1,"character":portable});
    let bytes=serde_json::to_vec_pretty(&payload).map_err(|e|e.to_string())?;
    if bytes.len()>5_000_000{return Err("Character export exceeds the 5 MB size limit.".into());}
    fs::write(&path,bytes).map_err(|e|format!("Could not export character: {e}"))?;Ok(path.to_string_lossy().to_string())
}
#[tauri::command]
fn import_character(file_path:String)->Result<Value,String>{
    let path=PathBuf::from(file_path);
    if !path.is_absolute()||!path.is_file()||!path.extension().and_then(|ext|ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("json")){return Err("Choose an existing Kotoba character JSON file.".into());}
    let metadata=fs::metadata(&path).map_err(|e|e.to_string())?;if metadata.len()==0||metadata.len()>5_000_000{return Err("Character file is empty or exceeds the 5 MB size limit.".into());}
    let payload:Value=serde_json::from_slice(&fs::read(path).map_err(|e|e.to_string())?).map_err(|e|format!("Invalid character JSON: {e}"))?;
    let character=if payload["format"]=="kotoba-character"&&payload["format_version"]==1{payload["character"].clone()}else{payload};
    validate_character(&character)?;Ok(character)
}
fn validate_character(character:&Value)->Result<(),String>{
    if !character.is_object(){return Err("Character file must contain a JSON object.".into());}
    for (field,max) in [("name",80usize),("target_language",40),("native_language",40),("personality",4000),("learner_level",40)]{
        let value=character[field].as_str().ok_or_else(||format!("Character field '{field}' is missing or invalid."))?;
        if value.trim().is_empty()||value.chars().count()>max{return Err(format!("Character field '{field}' must be non-empty and no longer than {max} characters."));}
    }
    if character["extra_rules"].as_array().is_none_or(|rules|rules.len()>100||rules.iter().any(|rule|rule.as_str().is_none_or(|text|text.len()>1000))){return Err("Character extra rules are invalid or too large.".into());}
    if character["voice_description"].as_str().is_some_and(|text|text.chars().count()>1000){return Err("Character voice description exceeds 1,000 characters.".into());}
    if character["avatar_data_url"].as_str().is_some_and(|image|image.len()>3_000_000||!(image.starts_with("data:image/jpeg;base64,")||image.starts_with("data:image/png;base64,")||image.starts_with("data:image/gif;base64,")||image.starts_with("data:image/webp;base64,"))){return Err("Character profile image is invalid or exceeds the size limit.".into());}
    Ok(())
}
#[tauri::command]
fn delete_voice_reference(id:String)->Result<(),String>{
    let path=voice_reference_path(&id)?;
    fs::remove_file(path).map_err(|e|format!("Could not remove reference audio: {e}"))
}
#[tauri::command]
fn save_audio_file(audio_base64:String,file_path:String)->Result<String,String>{
    if audio_base64.len()>140_000_000{return Err("Audio file is too large to save (maximum 100 MB).".into());}
    let path=PathBuf::from(file_path);
    if !path.is_absolute()||!path.extension().and_then(|ext|ext.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("wav")){
        return Err("Choose an absolute file path ending in .wav.".into());
    }
    let bytes=base64::engine::general_purpose::STANDARD.decode(audio_base64).map_err(|e|format!("Invalid audio data: {e}"))?;
    if bytes.len()>100_000_000{return Err("Audio file is too large to save (maximum 100 MB).".into());}
    if bytes.len()<12||&bytes[..4]!=b"RIFF"||&bytes[8..12]!=b"WAVE"{return Err("The generated audio is not a valid WAV file.".into());}
    fs::write(&path,bytes).map_err(|e|format!("Could not save WAV file: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}
fn backup_database(source:&Connection,path:&PathBuf)->Result<(),String>{
    let mut destination=Connection::open(path).map_err(|e|format!("Could not create database backup: {e}"))?;
    let backup=Backup::new(source,&mut destination).map_err(|e|format!("Could not start database backup: {e}"))?;
    backup.run_to_completion(128,std::time::Duration::from_millis(20),None).map_err(|e|format!("Could not finish database backup: {e}"))
}
fn backup_timestamp()->String{
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|duration|duration.as_nanos().to_string()).unwrap_or_else(|_|"unknown-time".into())
}
fn validate_backup_reference_name(name:&str)->Result<(),String>{
    let path=PathBuf::from(name);
    if path.file_name().and_then(|part|part.to_str())!=Some(name){return Err("Backup contains an unsafe reference-audio filename.".into());}
    let id=path.file_stem().and_then(|part|part.to_str()).unwrap_or("");
    let ext=path.extension().and_then(|part|part.to_str()).unwrap_or("").to_ascii_lowercase();
    if !valid_reference_id(id)||!matches!(ext.as_str(),"wav"|"flac"|"ogg"){return Err("Backup contains an unsupported reference-audio file.".into());}
    Ok(())
}
#[tauri::command]
fn export_data_backup(file_path:String,state:tauri::State<AppState>)->Result<String,String>{
    let output=PathBuf::from(&file_path);
    if !output.is_absolute()||!output.extension().and_then(|part|part.to_str()).is_some_and(|ext|ext.eq_ignore_ascii_case("kotoba")){
        return Err("Choose an absolute path ending in .kotoba for the backup.".into());
    }
    let root=app_dir();fs::create_dir_all(root.join("backups")).map_err(|e|e.to_string())?;
    let temp_db=root.join("backups").join(format!("export-{}.sqlite3",backup_timestamp()));
    let result=(||{
        let db=state.db.lock().map_err(|e|e.to_string())?;
        backup_database(&db,&temp_db)?;
        let database=fs::read(&temp_db).map_err(|e|format!("Could not read completed database backup: {e}"))?;
        if database.len()>250_000_000{return Err("Database backup exceeds the 250 MB safety limit.".into());}
        let refs_dir=root.join("voice-references");let mut references=Vec::new();let mut reference_bytes=0usize;
        match fs::read_dir(refs_dir){
            Ok(entries)=>for entry in entries{
                let entry=entry.map_err(|e|format!("Could not list voice references: {e}"))?;
                if !entry.file_type().map(|kind|kind.is_file()).unwrap_or(false){continue;}
                let filename=entry.file_name().to_string_lossy().to_string();validate_backup_reference_name(&filename)?;
                let bytes=fs::read(entry.path()).map_err(|e|format!("Could not read voice reference {filename}: {e}"))?;
                reference_bytes=reference_bytes.saturating_add(bytes.len());
                if bytes.is_empty()||bytes.len()>50_000_000||reference_bytes>100_000_000{return Err("Voice references exceed the backup size limits.".into());}
                references.push(BackupReference{filename,audio_base64:base64::engine::general_purpose::STANDARD.encode(bytes)});
            },
            Err(error) if error.kind()==std::io::ErrorKind::NotFound=>{},
            Err(error)=>return Err(format!("Could not access voice references: {error}")),
        }
        let mut backup_settings=read_settings(&state.settings_path);backup_settings.api_key.clear();
        let payload=DataBackup{format_version:1,created_at:backup_timestamp(),settings:backup_settings,database_base64:base64::engine::general_purpose::STANDARD.encode(database),voice_references:references};
        let encoded=serde_json::to_vec(&payload).map_err(|e|format!("Could not encode backup: {e}"))?;
        if encoded.len()>500_000_000{return Err("Backup exceeds the 500 MB safety limit.".into());}
        fs::write(&output,encoded).map_err(|e|format!("Could not write backup file: {e}"))?;
        Ok(output.to_string_lossy().to_string())
    })();
    let _=fs::remove_file(&temp_db);result
}
#[tauri::command]
fn restore_data_backup(file_path:String,state:tauri::State<AppState>)->Result<String,String>{
    let input=PathBuf::from(&file_path);
    if !input.is_absolute()||!input.is_file(){return Err("Choose an existing Kotoba backup file.".into());}
    let metadata=fs::metadata(&input).map_err(|e|e.to_string())?;
    if metadata.len()==0||metadata.len()>500_000_000{return Err("Backup file is empty or exceeds the 500 MB safety limit.".into());}
    let payload:DataBackup=serde_json::from_slice(&fs::read(&input).map_err(|e|e.to_string())?).map_err(|e|format!("This is not a valid Kotoba backup: {e}"))?;
    if payload.format_version!=1{return Err("This Kotoba backup format is not supported by this version.".into());}
    let database=base64::engine::general_purpose::STANDARD.decode(payload.database_base64).map_err(|e|format!("Backup database data is invalid: {e}"))?;
    if database.is_empty()||database.len()>250_000_000{return Err("Backup database is empty or too large.".into());}
    let root=app_dir();let staging=root.join(format!("restore-{}.sqlite3",backup_timestamp()));
    let references_stage=root.join(format!("restore-{}-references",backup_timestamp()));
    let result=(||{
        fs::write(&staging,&database).map_err(|e|format!("Could not stage backup database: {e}"))?;
        let source=Connection::open(&staging).map_err(|e|format!("Backup database cannot be opened: {e}"))?;
        let integrity:String=source.query_row("PRAGMA integrity_check",[],|row|row.get(0)).map_err(|e|format!("Could not validate backup database: {e}"))?;
        if integrity!="ok"{return Err(format!("Backup database failed integrity check: {integrity}"));}
        let tables:i64=source.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('chats','learning_items')",[],|row|row.get(0)).map_err(|e|e.to_string())?;
        if tables!=2{return Err("Backup database is missing required Kotoba tables.".into());}
        fs::create_dir_all(&references_stage).map_err(|e|format!("Could not stage voice references: {e}"))?;
        let mut staged_bytes=0usize;
        for reference in &payload.voice_references{
            validate_backup_reference_name(&reference.filename)?;
            let bytes=base64::engine::general_purpose::STANDARD.decode(&reference.audio_base64).map_err(|e|format!("Reference audio data is invalid: {e}"))?;
            staged_bytes=staged_bytes.saturating_add(bytes.len());
            if bytes.is_empty()||bytes.len()>50_000_000||staged_bytes>100_000_000{return Err("Backup voice references exceed size limits.".into());}
            fs::write(references_stage.join(&reference.filename),bytes).map_err(|e|format!("Could not stage voice reference: {e}"))?;
        }
        if !payload.settings.api_key.is_empty(){store_api_key(&payload.settings.api_key)?;}
        let backups=root.join("backups");fs::create_dir_all(&backups).map_err(|e|e.to_string())?;
        let safety_copy=backups.join(format!("before-restore-{}.sqlite3",backup_timestamp()));
        {let current=state.db.lock().map_err(|e|e.to_string())?;backup_database(&current,&safety_copy)?;}
        {
            let mut current=state.db.lock().map_err(|e|e.to_string())?;
            let backup=Backup::new(&source,&mut current).map_err(|e|format!("Could not start restore: {e}"))?;
            backup.run_to_completion(128,std::time::Duration::from_millis(20),None).map_err(|e|format!("Could not restore database: {e}"))?;
            drop(backup);
            initialize_database(&current)?;
        }
        write_settings(&state.settings_path,&payload.settings).map_err(|e|format!("Data restored, but settings could not be saved: {e}"))?;
        let references=root.join("voice-references");fs::create_dir_all(&references).map_err(|e|format!("Data restored, but reference storage could not be created: {e}"))?;
        for entry in fs::read_dir(&references_stage).map_err(|e|e.to_string())?{
            let entry=entry.map_err(|e|e.to_string())?;let destination=references.join(entry.file_name());
            fs::copy(entry.path(),destination).map_err(|e|format!("Data restored, but a reference audio file could not be copied: {e}"))?;
        }
        Ok(format!("Kotoba data restored. A safety copy of the previous database was kept at {}.",safety_copy.display()))
    })();
    let _=fs::remove_file(&staging);let _=fs::remove_dir_all(&references_stage);result
}
pub fn run(){
    let dir=app_dir();let db=Connection::open(dir.join("tutor.sqlite3")).expect("open app database");
    initialize_database(&db).expect("initialize app database");
    let state=AppState{db:Mutex::new(db),settings_path:dir.join("settings.json"),download_cancellations:Mutex::new(HashMap::new()),hf_cli_install:tokio::sync::Mutex::new(())};
    let app=tauri::Builder::default().plugin(tauri_plugin_dialog::init()).manage(state).manage(WorkerState::default()).manage(InstallState::default())
        .on_permission_request(|_,kind|match kind{
            // WebKitGTK's default is to deny media requests. Kotoba only asks for
            // microphone access when the user starts recording; camera requests
            // and other permissions retain their normal default behavior.
            tauri::webview::PermissionKind::Microphone=>tauri::webview::PermissionResponse::Allow,
            _=>tauri::webview::PermissionResponse::Default,
        })
        .on_window_event(|window,event|{
            if matches!(event,tauri::WindowEvent::CloseRequested{..}){
                let workers=window.state::<WorkerState>();
                shutdown_workers(&workers);
                stop_install_jobs(&window.state::<InstallState>());
            }
        })
        .invoke_handler(tauri::generate_handler![load_settings,save_settings,export_data_backup,restore_data_backup,record_study_time,get_study_progress,export_learning_items,export_text_learning,import_learning_items,import_text_learning,add_dictionary_entries,correct_message,chat,transcribe,synthesize,save_audio_file,import_voice_reference,read_character_avatar,export_character,import_character,delete_voice_reference,download_tts_model,cancel_model_download,list_installed_models,remove_tts_model,delete_partial_model_download,worker_installed,worker_install_partial,install_worker,pause_worker_install,start_worker,stop_worker,worker_health,save_chat,list_chats,delete_chat,delete_all_chats,load_chat,list_learning_items,save_learning_item,review_learning_card,delete_learning_item,delete_all_learning_items]).build(tauri::generate_context!()).expect("error while building Voice Language Tutor");
    app.run(|handle,event|{
        if matches!(event,tauri::RunEvent::ExitRequested{..}|tauri::RunEvent::Exit){
            let workers=handle.state::<WorkerState>();
            shutdown_workers(&workers);
            stop_install_jobs(&handle.state::<InstallState>());
        }
    });
}

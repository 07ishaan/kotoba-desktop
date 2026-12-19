const {chromium}=require('playwright-core'), assert=require('node:assert/strict');
(async()=>{
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
const page=await browser.newPage({userAgent:'Test Linux',viewport:{width:1280,height:860}});
page.setDefaultTimeout(3200);
page.on('pageerror',e=>console.error(e.message));
await page.route('http://localhost/**',route=>{
 const path='dist'+new URL(route.request().url()).pathname;
 return route.fulfill({path:path==='dist/'?'dist/index.html':path})
});
await page.addInitScript(()=>{
 const chat={id:'1',language:'ja',title:'Sample session',level:'N3',updated_at:'2026-05-01',messages:[{id:'1',role:'assistant',content:'Example sentence'}]};
 let abort;
 window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
   if(cmd==='synthesize')return new Promise((resolve,reject)=>{abort=reject});
   if(cmd==='stop_worker'){abort(new Error('stopped'));return 'Stopped';}
   return ({
 load_settings:{character:{reference_audio_id:'fixture',reference_audio_text:'Test'}},list_installed_models:[],list_chats:[chat],load_chat:chat,
 list_learning_items:[{id:'1',kind:args?.kind,data:{word:'Word',jlpt:'N3'},learned:true}],
 get_study_progress:{daily:[]}
 }[cmd])}}
});
await page.goto('http://localhost/');
const click=s=>page.locator(s).first().click();
const nav=s=>page.locator('.nav').filter({hasText:s}).first().click();
await page.waitForSelector('.twilight');
await page.waitForTimeout(520);
await nav('History');
await page.fill('.historySearch','absent');await page.waitForSelector('text=No conversations match');
await page.fill('.historySearch','N3');await click('.historyItem');
await click('.msgActions button');
await page.waitForSelector('text=Generating speech');
await click('button:has-text("Stop worker")');
await page.waitForSelector('button:has-text("Play voice")');
await page.locator('.bubble').selectText();
await click('button:has-text("Study"):not(.nav)');
await click('.studyPick button');await page.waitForSelector('.libraryFilters');
assert.equal(await page.locator('.learningPage input').nth(1).inputValue(),'Example sentence');
await click('button:has-text("Manage files")');
await page.waitForTimeout(500);
await click('.libraryFilters .dropdownTrigger');
await page.keyboard.press('End');await page.keyboard.press('Enter');
await page.waitForSelector('text=No entries match');
await nav('Study progress');await page.waitForSelector('.levelProgress');
assert.match(await page.locator('.levelProgress').innerText(),/3 \/ 3/);
await nav('Settings');await page.waitForSelector('.deviceSettings');
await page.emulateMedia({reducedMotion:'reduce'});
await nav('Conversation');
assert.equal(await page.evaluate(()=>document.getAnimations().length),0);
console.log('Kotoba UI smoke checks passed');
}finally{await browser.close()}
})()

import assert from 'node:assert/strict';
import test from 'node:test';
import { customDualVoiceExtra, dualVoiceForMode, dualVoiceValidation } from '../src/lib/utils/tts-dual-voice.ts';

const cfg = {custom_dual_voice_enabled:true,custom_voice:'kitty',custom_narrator_voice:' amelia '};
test('only opted-in text chat sends narrator fields',()=>{
 assert.deepEqual(customDualVoiceExtra(cfg,false),{});
 assert.deepEqual(customDualVoiceExtra({},true),{});
 assert.deepEqual(customDualVoiceExtra(cfg,true),{dual_voice_enabled:true,narrator_voice:'amelia'});
});
test('non-Voice Everything preserves original single-voice mode and settings',()=>{
 const original={speed:1,api_key:'test-key',...customDualVoiceExtra(cfg,true)};
 assert.equal(dualVoiceForMode(original,'Voice Everything').dual_voice_enabled,true);
 for(const mode of ['Voice Only Quotes','Voice Outside Quotes','Voice Dialogue Lines','Ignore Asterisks','Custom Regex','Custom Regex (Keep)']){
  assert.deepEqual(dualVoiceForMode(original,mode),{speed:1,api_key:'test-key'});
 }
 assert.equal(original.dual_voice_enabled,true);
});
test('validation checks narrator, character voice and RVC conflict',()=>{
 assert.equal(dualVoiceValidation(cfg),null);
 assert.equal(dualVoiceValidation({...cfg,custom_narrator_voice:''}),'invalid_voice');
 assert.equal(dualVoiceValidation({...cfg,custom_narrator_voice:'kitty'}),'invalid_voice');
 assert.equal(dualVoiceValidation({...cfg,custom_voice:''}), 'invalid_voice');
 assert.equal(dualVoiceValidation({...cfg,rvc_enabled:true,rvc_file:'voice.pth'}),'rvc');
 assert.equal(dualVoiceValidation({...cfg,custom_dual_voice_enabled:false,rvc_enabled:true,rvc_file:'voice.pth'}),null);
});

test('legacy absent defaults and disabled narrator edits do not invalidate existing speech', async()=>{
 const { dualVoiceCacheChanged }=await import('../src/lib/utils/tts-dual-voice.ts');
 assert.equal(dualVoiceCacheChanged({}, {custom_dual_voice_enabled:false,custom_narrator_voice:''}),false);
 assert.equal(dualVoiceCacheChanged({custom_dual_voice_enabled:false,custom_narrator_voice:'a'},{custom_dual_voice_enabled:false,custom_narrator_voice:'b'}),false);
 assert.equal(dualVoiceCacheChanged({},cfg),true);
 assert.equal(dualVoiceCacheChanged(cfg,{...cfg,custom_narrator_voice:'other'}),true);
 assert.equal(dualVoiceCacheChanged(cfg,{...cfg,custom_dual_voice_enabled:false}),true);
});

test('mixed message payload omits fenced code, tool payloads and link destinations',async()=>{
 const { sanitizeVoiceMarkup }=await import('../src/lib/utils/tts-dual-voice.ts');
 const raw='She waves. ' + String.fromCharCode(96).repeat(3) + ' "CODE_SENTINEL" ' + String.fromCharCode(96).repeat(3) + ' <tool_call>"TOOL_SENTINEL"</tool_call> [the sign](https://example.test/URL_SENTINEL) "Hello!"';
 const clean=sanitizeVoiceMarkup(raw);
 assert.equal(clean.replace(/\s+/g,' ').trim(),'She waves. the sign "Hello!"');
 assert.equal(sanitizeVoiceMarkup('Hello. <tool_result>HIDDEN'), 'Hello.  ');
});
test('effective mixed routing never falls back to another voice, live requests stay single',async()=>{
 const { isDualVoice, voiceForSpeechRequest, permitsBrowserFallback }=await import('../src/lib/utils/tts-dual-voice.ts');
 const extra=customDualVoiceExtra(cfg,true);
 assert.equal(isDualVoice('Custom',extra,'Voice Everything'),true);
 assert.equal(isDualVoice('Custom',extra,'Ignore Asterisks'),false);
 assert.equal(isDualVoice('Piper',extra,'Voice Everything'),false);
 assert.equal(voiceForSpeechRequest('Custom','', 'legacy-id',true),'');
 assert.equal(voiceForSpeechRequest('Custom','', 'legacy-id',false),'legacy-id');
 assert.equal(voiceForSpeechRequest('Custom','kitty','',false),'kitty');
 assert.equal(permitsBrowserFallback('Custom',extra,true),false);
 assert.equal(permitsBrowserFallback('Custom',{},false),true);
 assert.equal(permitsBrowserFallback('Piper',{},false),false);
 assert.equal(permitsBrowserFallback('Custom',{rvc_strict:true},false),false);
});
test('empty explicit dialogue ID is not silently defaulted',async()=>{
 const { customDialogueVoice }=await import('../src/lib/utils/tts-dual-voice.ts');
 assert.equal(customDialogueVoice({...cfg,custom_voice:''},true),'');
 assert.equal(customDialogueVoice({...cfg,custom_voice:''},false),'alloy');
 assert.equal(customDialogueVoice({...cfg,custom_dual_voice_enabled:false,custom_voice:''},true),'alloy');
});


test('complete mixed speech keeps its terminal quote for backend role planning',async()=>{
 const { prepareBoundedVoiceText }=await import('../src/lib/utils/tts-dual-voice.ts');
 const raw='"'+'a'.repeat(54_000)+'"';
 assert.deepEqual(prepareBoundedVoiceText(raw,true,54_000,900,()=>{throw new Error('must not chunk mixed text in frontend');}),{text:raw,truncated:false});
 const short=prepareBoundedVoiceText('abcdef',false,4,2,()=>['ab','cd','ef']);
 assert.deepEqual(short,{text:'ab',truncated:true});
});

test('invalid dual-voice draft can close without persisting, but Save remains blocked',async()=>{
 const { readFileSync }=await import('node:fs');
 const source=readFileSync(new URL('../src/lib/components/modals/VoiceModal.svelte',import.meta.url),'utf8');
 const begin=source.indexOf('  async function close() {');
 const end=source.indexOf('  function handleKeydown',begin);
 assert.ok(begin>=0 && end>begin);
 let wrote=0,closed=0,clear=0;
 await new Function('clearClip','charData','showModels','collectFields','validateDualVoiceDraft','writeMirrors','dialogStore','savingVoice',source.slice(begin,end)+'\nreturn close();')(
  ()=>clear++,{id:'demo'},false,()=>({}),()=>false,()=>wrote++,{closeModal:()=>closed++},false);
 assert.equal(clear,1);assert.equal(wrote,0);assert.equal(closed,1);
 assert.match(source,/function saveSettings\(\) \{[\s\S]*?if \(!validateDualVoiceDraft\(fields\)\) return;/);
});

test('narrator draft rejects Unicode C1 controls before Save or Preview',()=>{
 assert.equal(dualVoiceValidation({...cfg,custom_narrator_voice:'am\u0085elia'}),'invalid_voice');
 assert.equal(dualVoiceValidation({...cfg,custom_narrator_voice:'voice\u009fID'}),'invalid_voice');
});

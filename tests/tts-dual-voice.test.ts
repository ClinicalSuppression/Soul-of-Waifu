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

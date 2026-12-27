import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import ts from 'typescript';
import * as dual from '../src/lib/utils/tts-dual-voice.ts';
import * as stream from '../src/lib/utils/tts-live-dual-voice.ts';
import {livePhrases} from '../src/lib/utils/tts-chunks.ts';
const source=fs.readFileSync(new URL('../src/lib/stores/tts.svelte.ts',import.meta.url),'utf8');
function method<T>(name:string, next:string, bindings:Record<string,unknown>):T {
 const a=source.indexOf(name),b=source.indexOf(next,a);
 assert.ok(a>=0&&b>a);
 const raw=source.slice(a,b).trim().replace(/^private /,'').replace(/^async /,'async function ').replace(/^(?!async function )(\w+)\(/,'function $1(');
 const js=ts.transpileModule(raw,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const fn=raw.match(/function (\w+)/)![1];
 return new Function(...Object.keys(bindings),js+'\nreturn '+fn)(...Object.values(bindings));
}
const extra={dual_voice_enabled:true,narrator_voice:'amelia',model:'neutts-mini-1'};
const opts={mode:'Voice Everything',speak:{engine:'Custom',voice:'kitty',extra}};
test('live store accepts opt-in dual voice, retaining the existing queue',()=>{
 const begin=method<Function>('  beginLiveStream(','  isLiveStreamed(',{...dual,...stream,isTauri:()=>true,TTS_STREAM_QUOTE_MODES:new Set(),clampVolume:()=>100,appLogger:{info(){} }});
 const ctx={cancelLiveStream(){},stopAudio(){},speakEpoch:0,liveEpoch:0,streamedMessageIds:new Set()};
 assert.equal(begin.call(ctx,'Test','m1',opts,(s:string)=>s),true);
 assert.equal((ctx as any).liveDual,true);
});
test('live queue flushes only ready role-specific segments without waiting for final',()=>{
 const flush=method<Function>('  private flushLivePending(','  private enqueueLiveSegment(',{...stream,livePhrases,TTS_STREAM_MAX_CHUNKS:150});
 const captured:any[]=[];
 const ctx={liveDual:true,liveDualHalted:false,liveDualEmitted:[],liveRaw:'*She waves.* "Hello. More',livePending:'',enqueueLiveSegment(text:string,role:string){captured.push({role,text});return true},haltDualStream(){throw new Error('Unexpected conflict')}};
 flush.call(ctx,false);
 assert.deepEqual(captured,[{role:'narration',text:'She waves.'},{role:'dialogue',text:'Hello.'}]);
 ctx.liveRaw+=' dialogue."';
 flush.call(ctx,true);
 assert.deepEqual(captured,[{role:'narration',text:'She waves.'},{role:'dialogue',text:'Hello.'},{role:'dialogue',text:'More dialogue.'}]);
});
test('live IPC sends narrator and dialogue IDs separately, without re-parsing',async()=>{
 const calls:any[]=[];
 const synth=method<Function>('  private async synthesizeLiveSegment(','  async finishLiveStream(',{...dual,...stream,ttsSpeakChunk:async(...a:any[])=>{calls.push(a);return{success:true,audio_path:'neutral.wav'}},appLogger:{info(){},warn(){}}});
 const ctx={liveOpts:opts,liveDual:true,liveCharName:'Test',liveMessageId:'m1',liveEpoch:3,pcmId:null,toastBackendError(){throw new Error('Unexpected error')}};
 await synth.call(ctx,{text:'She waves.',role:'narration'},0,3);
 await synth.call(ctx,{text:'Hello.',role:'dialogue'},1,3);
 assert.deepEqual(calls.map(a=>[a[0],a[4].voice,a[4].extra.dual_voice_enabled]),[['She waves.','amelia',undefined],['Hello.','kitty',undefined]]);
});
test('appended mixed streaming prefixes never change previously emitted words or roles',()=>{
 const raw='*She waits.* "First sentence. Do not rush. Next sentence."\n*Birds sing.* "Goodbye."';
 let emitted:stream.LiveVoiceSegment[]=[];
 for(let i=1;i<=raw.length;i++){
   const planned=stream.planLiveDualVoice(raw.slice(0,i),false,livePhrases);
   const r=stream.reconcileLiveDualVoice(emitted,planned);
   assert.equal(r.conflict,false,'at prefix '+i);
   emitted.push(...r.ready);
 }
 const final=stream.reconcileLiveDualVoice(emitted,stream.planLiveDualVoice(raw,true,livePhrases));
 assert.equal(final.conflict,false);
});
test('punctuation streamed one character at a time does not revise a spoken phrase',()=>{
 const raw='She waits... "Really?! Yes." Then she nods.';
 const emitted:stream.LiveVoiceSegment[]=[];
 for(let i=1;i<=raw.length;i++){
   const r=stream.reconcileLiveDualVoice(emitted,stream.planLiveDualVoice(raw.slice(0,i),false,livePhrases));
   assert.equal(r.conflict,false,'at prefix '+i+' '+raw.slice(0,i));
   emitted.push(...r.ready);
 }
 assert.equal(stream.reconcileLiveDualVoice(emitted,stream.planLiveDualVoice(raw,true,livePhrases)).conflict,false);
});
test('opted-in dual IPC cannot silently use dialogue voice without a role',async()=>{
 const calls:any[]=[];
 const synth=method<Function>('  private async synthesizeLiveSegment(','  async finishLiveStream(',{...dual,...stream,ttsSpeakChunk:async(...a:any[])=>{calls.push(a);return{success:true,audio_path:'neutral.wav'}},appLogger:{info(){},warn(){}}});
 const ctx={liveOpts:opts,liveDual:true,liveCharName:'Test',liveMessageId:'m1',liveEpoch:3,pcmId:null,liveSynthQueue:[],haltDualStream(){},toastBackendError(){}};
 await synth.call(ctx,{text:'She waves.'},0,3);
 assert.equal(calls.length,0);
});
test('legacy single-voice requests still keep their original voice and parameters',async()=>{
 const calls:any[]=[];
 const synth=method<Function>('  private async synthesizeLiveSegment(','  async finishLiveStream(',{...dual,...stream,ttsSpeakChunk:async(...a:any[])=>{calls.push(a);return{success:true,audio_path:'neutral.wav'}},appLogger:{info(){},warn(){}}});
 const ctx={liveOpts:{speak:{engine:'Custom',voice:'kitty',extra:{model:'neutts-mini-1',speed:1}}},liveDual:false,liveCharName:'Test',liveMessageId:'m1',liveEpoch:3,pcmId:null,toastBackendError(){}};
 await synth.call(ctx,{text:'Hello.'},0,3);
 assert.deepEqual(calls.map(a=>[a[0],a[4].voice,a[4].extra]),[['Hello.','kitty',{model:'neutts-mini-1',speed:1}]]);
});

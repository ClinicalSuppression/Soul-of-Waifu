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
 assert.match((ctx as any).liveGeneration,/^[0-9a-f]{10}$/);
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
 const ctx={liveOpts:opts,liveDual:true,liveCharName:'Test',liveMessageId:'sow-mix-v1-0123456789:other',liveGeneration:'abcdef0123',liveEpoch:3,pcmId:null,toastBackendError(){throw new Error('Unexpected error')}};
 await synth.call(ctx,{text:'She waves.',role:'narration'},0,3);
 await synth.call(ctx,{text:'Hello.',role:'dialogue'},1,3);
 assert.deepEqual(calls.map(a=>[a[0],a[4].voice,a[4].extra.dual_voice_enabled]),[['She waves.','amelia',undefined],['Hello.','kitty',undefined]]);
 assert.deepEqual(calls.map(a=>[a[2],a[5]]),Array(2).fill(['sow-mix-v1-0123456789:other','abcdef0123']));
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
 assert.deepEqual(calls.map(a=>[a[2],a[5]]),[['m1',undefined]]);
});
test('revision halt drops queued speech and owned PCM and active playback',()=>{
 const halt=method<Function>('  private haltDualStream(','  private async runLiveSynth(',{appLogger:{warn(){}},i18n:{pick:()=>({mixedStreamStopped:()=>'',voiceTitle:'Voice'})},ttsRuntimeRu:{},ttsRuntimeEn:{},sow_toast(){}});
 let released=0,stopped=0;
 const ctx={liveDualHalted:false,liveSynthQueue:[{text:'stale',role:'dialogue'}],liveReadyQueue:['stale.wav'],preloaded:{},releasePcm(){released++},stopAudio(){stopped++},checkSettled(){}};
 halt.call(ctx,'revision');
 assert.equal(ctx.liveSynthQueue.length,0);
 assert.equal(ctx.liveReadyQueue.length,0);
 assert.equal(ctx.preloaded,null);
 assert.equal(released,1);assert.equal(stopped,1);
});
test('total mixed parts respect the configured cap even after queue drains',()=>{
 const flush=method<Function>('  private flushLivePending(','  private enqueueLiveSegment(',{...stream,livePhrases,TTS_STREAM_MAX_CHUNKS:150});
 const captured:any[]=[];
 let halted='';
 const ctx={liveDual:true,liveDualHalted:false,liveDualEmitted:[],liveDualTotal:0,liveRaw:'One. "Two." Three.',livePending:'',liveOpts:{speak:{extra:{max_chunks:2}}},enqueueLiveSegment(text:string,role:string){captured.push({role,text});return true},haltDualStream(reason:string){halted=reason}};
 flush.call(ctx,true);
 assert.equal(captured.length,2);
 assert.equal(halted,'limit');
});
test('new tool round resets comparison only for its owner; total and queue stay intact',()=>{
 const round=method<Function>('  beginLiveRound(','  pushLiveText(',{});
 const queue=[{text:'Checking.',role:'narration'}];
 const ctx={liveDual:true,liveClosed:false,liveMessageId:'owned',liveDualHalted:false,liveRaw:'Checking.',liveDualSource:'Checking.',liveDualEmitted:queue.slice(),liveDualTotal:1,liveSynthQueue:queue};
 round.call(ctx,'other'); assert.equal(ctx.liveRaw,'Checking.');
 round.call(ctx,'owned'); assert.equal(ctx.liveRaw,''); assert.equal(ctx.liveDualSource,''); assert.equal(ctx.liveDualEmitted.length,0); assert.equal(ctx.liveDualTotal,1); assert.deepEqual(ctx.liveSynthQueue,queue);
});
test('halted finalizer cannot concatenate, persist, or suggest full replay',async()=>{
 let combined=0;
 const fn=method<Function>('  async finishLiveStream(','  cancelLiveStream(',{ttsConcatChunks:async()=>{combined++;return{success:true,audio_path:'must-not-exist.wav'}},ttsDeleteMessageAudio:async()=>{},invoke:async()=>{},appLogger:{info(){},warn(){}}});
 const ctx={liveMessageId:'m',liveGeneration:'m_mix_123',liveEpoch:3,liveCharName:'Test',liveDual:true,liveDualHalted:'revision',livePlayDone:0,liveSynthDone:1,pcmId:'',liveChunkIndex:1,streamedMessageIds:new Set(['m']),flushLivePending(){},checkSettled(){(this as any).settleLive()},audio:null,speakingMessageId:'m'};
 const result=await fn.call(ctx,{expectedId:'m'});
 assert.deepEqual(result,{status:'halted',audioPath:null,played:false});
 assert.equal(ctx.liveMessageId,null);
 assert.equal(combined,0);
});
test('delayed PCM setup is canceled if mixed stream halts before session admission',async()=>{
 let complete!:()=>void; const pending=new Promise<void>(r=>{complete=r}); const events:any[]=[];
 const fn=method<Function>('  private async beginPcm(','  private checkSettled(',{invoke:async(name:string,args:unknown)=>{events.push([name,args]);if(name==='voice_begin') await pending},settingsStore:{system:{audioOutputDevice:'default'}},appLogger:{warn(){}},setInterval:()=>0});
 const ctx={liveEpoch:4,liveDualHalted:false as boolean|string,liveVolume:100,pcmId:'',pausedMessageId:null,liveMessageId:'m'};
 const run=fn.call(ctx,4); ctx.liveDualHalted='revision';complete();await run;
 assert.equal(ctx.pcmId,'');assert.equal(events.at(-1)[0],'voice_control');assert.equal(events.at(-1)[1].action,'cancel');
});
test('halted mixed chat retains turn marker so later autospeak does not replay',async()=>{
 let combined=0;
 const fn=method<Function>('  async finishLiveStream(','  cancelLiveStream(',{ttsConcatChunks:async()=>{combined++;return{success:true,audio_path:'must-not-exist.wav'}},ttsDeleteMessageAudio:async()=>{},invoke:async()=>{},appLogger:{info(){},warn(){}}});
 const ctx={liveMessageId:'m',liveGeneration:'m_mix_123',liveEpoch:3,liveCharName:'Test',liveDual:true,liveDualHalted:'revision',livePlayDone:0,liveSynthDone:1,pcmId:'',liveChunkIndex:1,streamedMessageIds:new Set(['m']),flushLivePending(){},checkSettled(){(this as any).settleLive()},audio:null,speakingMessageId:'m'};
 const result=await fn.call(ctx,{expectedId:'m'});
 assert.equal(result.status,'halted');
 assert.ok(ctx.streamedMessageIds.has('m'));
 assert.equal(combined,0);
});
test('in-flight synthesis cannot enter playback after a revision halt or send stale queue entries',async()=>{
 let done!:(p:string)=>void;
 const pending=new Promise<string>(r=>{done=r});
 let invoked=0,played=0;
 const fn=method<Function>('  private async runLiveSynth(','  private preloaded:',{settingsStore:{system:{voiceConfig:{native:false}}},appLogger:{warn(){}},ttsDeleteMessageAudio:async()=>{}});
 const ctx={liveSynthBusy:false,liveEpoch:1,liveMessageId:'m',liveGeneration:'m_mix_1',liveCharName:'Test',liveDual:true,liveDualHalted:false as boolean|string,liveSynthQueue:[{text:'One.',role:'narration'},{text:'Old.',role:'dialogue'}],liveReadyQueue:[],liveChunkIndex:0,liveSynthDone:0,pcmId:'',livePlayBusy:false,synthesizeLiveSegment(){invoked++;return pending},runLivePlay(){played++},checkSettled(){},runLiveSynth:()=>{}};
 const run=fn.call(ctx);
 ctx.liveDualHalted='revision';ctx.liveSynthQueue=[];ctx.liveReadyQueue=[];
 done('old.wav');await run;
 assert.equal(invoked,1);assert.equal(played,0);assert.deepEqual(ctx.liveReadyQueue,[]);
});
test('mixed visibility filter runs before unsafe expansion and after expanded text',()=>{
 const func=method<Function>('  private projectMixedLive(','  beginLiveRound(',{...stream});
 let expandedInput:string|undefined;
 const ctx={liveExpand(x:string){expandedInput=x;return x+' [TOOL: lookup {"value":"SECRET_AFTER"'}};
 const value=func.call(ctx,'Open. [TOOL: lookup {"value":"SECRET_BEFORE"',false);
 assert.equal(typeof expandedInput,'string');
 assert.doesNotMatch(expandedInput!,/SECRET_BEFORE/);
 assert.doesNotMatch(value,/SECRET_/);
});
test('late synthesis writes are reaped using the cancelled generation prefix only',async()=>{
 let done!:(s:string)=>void;
 const pending=new Promise<string>(r=>{done=r}); const cleaned:any[]=[];
 const fn=method<Function>('  private async runLiveSynth(','  private preloaded:',{settingsStore:{system:{voiceConfig:{native:false}}},appLogger:{warn(){}},ttsDeleteMessageAudio:async(c:unknown,id:unknown,generation:unknown)=>{cleaned.push([c,id,generation])}});
 const ctx={liveSynthBusy:false,liveEpoch:1,liveMessageId:'m',liveGeneration:'m_mix_old',liveCharName:'Test',liveDual:true,liveDualHalted:false,liveSynthQueue:[{text:'One.',role:'narration'}],liveChunkIndex:0,synthesizeLiveSegment(){return pending}};
 const run=fn.call(ctx);
 ctx.liveEpoch=2;ctx.liveGeneration='m_mix_new';ctx.liveSynthBusy=true;
 done('old.wav');await run;
 assert.deepEqual(cleaned,[['Test','m','m_mix_old']]);
 assert.equal(ctx.liveSynthBusy,true);
});

test('cancelled single voice backend failure cannot start stale browser fallback',async()=>{
 let reject!:(x:unknown)=>void;const pending=new Promise((_r,j)=>{reject=j});let browser=0;
 const speak=method<Function>('  async speakMessage(','  async replayMessage(',{
  ...dual,...stream,filterVoicingText:(s:string)=>s,prepareBoundedVoiceText:(s:string)=>({text:s,truncated:false}),splitTtsChunks:()=>[],clampVolume:()=>100,
  isTauri:()=>true,ttsSpeak:()=>pending,appLogger:{info(){}},console:{warn(){}}
 });
 const ctx={speakEpoch:0,browserEpoch:0,cancelLiveStream(){},cacheText(){},stopAudio(){},synthesizingMessageId:null,toastBackendError(){},speakBrowser(){browser++;return true}};
 const run=speak.call(ctx,'Test','old','Hello.',{speak:{engine:'Edge-TTS',voice:'voice',extra:{}}});
 ctx.speakEpoch++;ctx.synthesizingMessageId='replacement';reject(new Error('failure'));
 assert.equal(await run,null);assert.equal(browser,0);assert.equal(ctx.synthesizingMessageId,'replacement');
});
test('an empty second tool round never re-emits the first round speech',async()=>{
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 const a=chat.indexOf('export async function runToolLoop('),b=chat.indexOf('function toolNeedsApproval(',a);
 assert.ok(a>=0&&b>a);
 const js=ts.transpileModule(chat.slice(a,b).replace('export async function','async function'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 let round=0;const said:string[]=[];
 const deps={resolveActiveProvider:()=>({kind:'openai',method:'Local LLM',headers:{},model:'mock'}),safeEnabledToolIds:()=>['check'],MAX_TOOL_LOOP_ITERATIONS:2,hasImagePart:()=>false,estimatePromptTokens:()=>1,clampGenerationTokens:()=>100,toOpenAIFunctionsWithExternal:()=>[],requestSampling:(x:unknown)=>x,
 fetchOpenAiSse:async(_e:unknown,_h:unknown,_p:unknown,cb:any)=>{round++;if(round===1){cb.onText('Checking.','Checking.');return{text:'Checking.',toolCalls:[{id:'c',name:'check',args:{},args_json:'{}'}]}}return{text:'',toolCalls:[]}},
 isToolAdvertised:()=>true,toolNeedsApproval:()=>false,imageResultDataUrl:()=>null,toolResultText:()=> 'done',looksLikeContextOverflow:()=>false};
 const run=new Function(...Object.keys(deps),js+'\nreturn runToolLoop')(...Object.values(deps));
 const result=await run([],{}, {onText:(_d:string,f:string)=>said.push(f)},{enabledTools:['check'],maxIterations:2,execute:async()=>({ok:true})});
 assert.equal(round,2);assert.equal(said.filter(x=>x==='Checking.').length,1);assert.notEqual(result.text,'Checking.');
});

test('late text and cancellation for a superseded generation cannot touch a replacement',()=>{
 const push=method<Function>('  pushLiveText(','  private flushLivePending(',{...stream});
 const cancel=method<Function>('  cancelLiveStream(','  async invalidateMessageAudio(',{ttsDeleteMessageAudio:async()=>{}});
 let flushed=0,stopped=0;
 const ctx={liveMessageId:'same',liveEpoch:8,liveClosed:false,liveDual:true,liveDualHalted:false,liveDualSource:'B',liveGeneration:'B',liveCharName:'Test',liveSynthQueue:['B'],liveReadyQueue:['B'],streamedMessageIds:new Set(['same']),projectMixedLive:(s:string)=>s,flushLivePending(){flushed++},releasePcm(){stopped++},stopAudio(){stopped++}};
 const old={id:'same',epoch:7};
 push.call(ctx,'A',old);
 cancel.call(ctx,old);
 assert.equal(ctx.liveMessageId,'same');assert.equal(ctx.liveDualSource,'B');
 assert.equal(flushed,0);assert.equal(stopped,0);assert.deepEqual(ctx.liveSynthQueue,['B']);
 push.call(ctx,'B more',{id:'same',epoch:8});assert.equal(flushed,1);
 cancel.call(ctx,{id:'same',epoch:8});
 assert.equal(ctx.liveMessageId,null);assert.equal(stopped,2);

});

test('late finalization and round starts are rejected for a replacement with the same message ID',async()=>{
 const finish=method<Function>('  async finishLiveStream(','  cancelLiveStream(',{});
 const round=method<Function>('  beginLiveRound(','  pushLiveText(',{});
 const ctx={liveMessageId:'same',liveEpoch:8,liveDual:true,liveClosed:false,liveDualHalted:false,liveRaw:'B',liveDualSource:'B',liveDualEmitted:['B']};
 assert.equal((await finish.call(ctx,{expectedId:'same',expectedEpoch:7})).status,'cancelled');
 round.call(ctx,'same',7);assert.equal(ctx.liveRaw,'B');assert.deepEqual(ctx.liveDualEmitted,['B']);
 round.call(ctx,'same',8);assert.equal(ctx.liveRaw,'');
});
test('tool fallback stripping and named XML tool parsing share the structural boundary',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function stripToolCalls(',a);
 assert.ok(a>=0&&b>a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','ownSpec','externalTools',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,()=>true,[]);
 const args={value:'escaped " literal </tool_call> SECRET_MARKER.'};
 const raw='<tool_call>'+JSON.stringify({name:'lookup',arguments:args})+'</tool_call> Visible.';
 assert.deepEqual(parse(raw),[{name:'lookup',args,hasArgs:true}]);
 assert.equal(stream.stripToolXmlBlocks(raw).trim(),'Visible.');
 assert.equal(stream.stripToolXmlBlocks(raw.slice(0,raw.lastIndexOf('</tool_call>'))),'');
});

test('JSON-string closing tags never reach mixed provider requests',async()=>{
 const project=method<Function>('  private projectMixedLive(','  beginLiveRound(',{...stream});
 const synth=method<Function>('  private async synthesizeLiveSegment(','  async finishLiveStream(',{...dual,...stream,ttsSpeakChunk:async(...a:any[])=>{requests.push(a);return{success:true,audio_path:'neutral.wav'}},appLogger:{info(){},warn(){}}});
 const requests:any[]=[];
 const raw='<tool_call>'+JSON.stringify({name:'lookup',arguments:{value:'literal </tool_call> SECRET_MARKER. More hidden.'}})+'</tool_call> She nods. "Hello."';
 const ctx={liveExpand:stream.stripToolXmlBlocks,liveOpts:opts,liveDual:true,liveCharName:'Test',liveMessageId:'m',liveEpoch:1,pcmId:null,toastBackendError(){throw Error('unexpected provider error')}};
 const text=project.call(ctx,raw,true);
 const parts=stream.planLiveDualVoice(text,true,livePhrases);
 for(let n=0;n<parts.length;n++)await synth.call(ctx,parts[n],n,1);
 assert.deepEqual(requests.map(a=>[a[0],a[4].voice]),[['She nods.','amelia'],['Hello.','kitty']]);
});

test('malformed final XML tool input returns a parse error without leaking hidden tail',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function stripToolCalls(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','ownSpec','externalTools',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,()=>true,[]);
 const malformed='<tool_call>{"name":"lookup","arguments":{"value":"oops}}</tool_call>';
 const result=parse(malformed);
 assert.equal(result.length,1);assert.match(result[0].parseError,/^XML_BAD_JSON/);
 assert.equal(result[0].name,'unknown');
 assert.equal(stream.stripToolXmlBlocks(malformed),'');
});
test('stale chat result and stale catch still cancel their specific captured owner',()=>{
 const chat=fs.readFileSync(new URL('../src/lib/stores/chat.svelte.ts',import.meta.url),'utf8');
 const resultStart=chat.indexOf('      clearPromptWait();\n',chat.indexOf("let result;",chat.indexOf('let liveOwner:LiveStreamOwner')));
 const resultEnd=chat.indexOf('      const speech: string = result.text;',resultStart);
 const resultBody=chat.slice(chat.lastIndexOf('      clearPromptWait();',resultEnd)+ '      clearPromptWait();'.length,resultEnd);
 const catchEnd=chat.indexOf("      if (msg === 'ABORTED') {",resultEnd);
 const catchStart=chat.lastIndexOf('    } catch (err: any) {',catchEnd)+'    } catch (err: any) {'.length;
 const catchBody=chat.slice(catchStart,catchEnd);
 const owner={id:'old',epoch:1},calls:any[]=[];
 const ttsStore={cancelLiveStream:(o:any)=>calls.push(o)};
 const run=(body:string)=>new Function('sameOrigin','liveOwner','ttsStore','err',body+'\nreturn true;')(()=>false,owner,ttsStore,new Error('ABORTED'));
 assert.equal(run(resultBody),false);assert.deepEqual(calls,[owner]);
 assert.equal(run(catchBody),false);assert.deepEqual(calls,[owner,owner]);
});

test('voice caller sends malformed XML-only tool errors back through successive tool rounds',async()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function stripToolCalls(',a);
 const parserJs=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','ownSpec','externalTools',parserJs+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,()=>true,[]);
 const calling=fs.readFileSync(new URL('../src/lib/stores/calling.svelte.ts',import.meta.url),'utf8');
 const start=calling.indexOf('      let finalSpeech = speech || full;');
 const end=calling.indexOf('        finalSpeech = stripToolCalls(finalSpeech);',start)+'        finalSpeech = stripToolCalls(finalSpeech);'.length;
 assert.ok(start>=0&&end>start);
 const fragment=calling.slice(start,end)+'\n      }\n      return finalSpeech;';
 const wrapped='async function run(speech:string){'+fragment.replace("await import('../tools/registry')",'mockRegistry')+'}';
 const body=ts.transpileModule(wrapped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const malformed='<tool_call>{"name":"lookup","arguments":{"value":"oops}}</tool_call>';
 const messages:any[]=[];let executed=0;
 const bindings={mockRegistry:{parseToolCalls:parse,stripToolCalls:stream.stripToolXmlBlocks,isVoiceCallable:()=>true,executeTool:async()=>{executed++;return null}},full:'',toolsEnabled:true,baseMessages:[],liveOwner:null,myTurn:1,ttsStore:{},snapshot:{},char:{name:'Test'},signal:new AbortController().signal,enabledMap:{},voiceToolResultText:()=>'',sendViaActiveProvider:async(convo:any[])=>{messages.push(convo.at(-1));return{text:messages.length===1?malformed:'Visible.'}}};
 const run=new Function(...Object.keys(bindings),body+'\nreturn run')(...Object.values(bindings));
 assert.equal(await run.call({turnEpoch:1,callIsStopped:false},malformed),'Visible.');
 assert.equal(messages.length,2);assert.equal(executed,0);
 assert.ok(messages.every(m=>m.content.includes('TOOL_ARGS_INVALID')&&m.content.includes('XML_BAD_JSON')));
});

test('voice caller does not execute unadvertised XML-only tool calls',async()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function stripToolCalls(',a);
 const parserJs=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','ownSpec','externalTools',parserJs+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,()=>true,[]);
 const calling=fs.readFileSync(new URL('../src/lib/stores/calling.svelte.ts',import.meta.url),'utf8');
 const start=calling.indexOf('      let finalSpeech = speech || full;');
 const end=calling.indexOf('        finalSpeech = stripToolCalls(finalSpeech);',start)+'        finalSpeech = stripToolCalls(finalSpeech);'.length;
 assert.ok(start>=0&&end>start);
 const fragment=calling.slice(start,end)+'\n      }\n      return finalSpeech;';
 const wrapped='async function run(speech:string){'+fragment.replace("await import('../tools/registry')",'mockRegistry')+'}';
 const body=ts.transpileModule(wrapped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const xml=(query:string)=>'<tool_call>'+JSON.stringify({name:'lookup',arguments:{query}})+'</tool_call>';
 const samples=[xml('plain'),xml('literal [TOOL:example]'), '\x60[TOOL:example]\x60 '+xml('plain'), '\x60\x60\x60text\n[TOOL:example]\n\x60\x60\x60\n'+xml('plain')];
 const messages:any[]=[];let executed=0;
 const bindings={mockRegistry:{parseToolCalls:parse,stripToolCalls:stream.stripToolXmlBlocks,isVoiceCallable:()=>true,executeTool:async()=>{executed++;return null}},full:'',toolsEnabled:true,baseMessages:[],liveOwner:null,myTurn:1,ttsStore:{},snapshot:{},char:{name:'Test'},signal:new AbortController().signal,enabledMap:{},voiceToolResultText:()=>'',sendViaActiveProvider:async(convo:any[])=>{messages.push(convo.at(-1));return{text:'Visible.'}}};
 const run=new Function(...Object.keys(bindings),body+'\nreturn run')(...Object.values(bindings));
 for(const sample of samples){
  await run.call({turnEpoch:1,callIsStopped:false},sample);
  assert.equal(messages.length,0,sample);assert.equal(executed,0,sample);
 }
 await run.call({turnEpoch:1,callIsStopped:false},'[TOOL:lookup] '+xml('literal [TOOL:example]'));
 assert.equal(messages.length,1,'actual adjacent bracket initiates one round');
 assert.equal(executed,2,'actual bracket and XML execute, literal marker does not');
 messages.length=0;executed=0;
 await run.call({turnEpoch:1,callIsStopped:false},'[TOOL:lookup {bad}] '+xml('plain'));
 assert.equal(messages.length,1,'malformed top-level bracket receives diagnostic');
 assert.equal(executed,0,'malformed bracket cannot authorize XML execution');
 assert.match(messages[0].content,/TOOL_ARGS_INVALID/);
 assert.equal(parse(xml('literal [TOOL:example]'))[0].name,'lookup','default text mode still parses XML');
});

test('voice recovery rejects nested markers in malformed bracket argument strings',async()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const parserJs=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',parserJs+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,()=>true,[]);
 const calling=fs.readFileSync(new URL('../src/lib/stores/calling.svelte.ts',import.meta.url),'utf8');
 const start=calling.indexOf('      let finalSpeech = speech || full;');
 const end=calling.indexOf('        finalSpeech = stripToolCalls(finalSpeech);',start)+'        finalSpeech = stripToolCalls(finalSpeech);'.length;
 assert.ok(start>=0&&end>start);
 const fragment=calling.slice(start,end)+'\n      }\n      return finalSpeech;';
 const wrapped='async function run(speech:string){'+fragment.replace("await import('../tools/registry')",'mockRegistry')+'}';
 const body=ts.transpileModule(wrapped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const xml='<tool_call>{"name":"get_system_info"}</tool_call>';
 const literal='[TOOL:get_system_info]';
 const malformed=[
  '[TOOL:web_search {"query":"literal '+literal+'"',
  '[TOOL:web_search {"query":"literal '+literal,
  '[TOOL:web_search {"query":"escaped '+String.fromCharCode(92)+'" '+literal,
  '[TOOL:web_search {bad "literal '+literal+'"}',
  '[TOOL:web_search {"query":'+JSON.stringify('escaped " '+literal),
  '[TOOL:web_search {"query":'+JSON.stringify('nested '+xml+' '+literal),
 ];
 const messages:any[]=[];const executed:string[]=[];
 const bindings={mockRegistry:{parseToolCalls:parse,stripToolCalls:strip,isVoiceCallable:()=>true,executeTool:async(name:string)=>{executed.push(name);return null}},full:'',toolsEnabled:true,baseMessages:[],liveOwner:null,myTurn:1,ttsStore:{},snapshot:{},char:{name:'Test'},signal:new AbortController().signal,enabledMap:{},voiceToolResultText:()=>'',sendViaActiveProvider:async(convo:any[])=>{messages.push(convo.at(-1));return{text:'Visible.'}}};
 const run=new Function(...Object.keys(bindings),body+'\nreturn run')(...Object.values(bindings));
 const executable=(text:string,mode:'text'|'voice')=>parse(text,mode).filter((c:any)=>!c.parseError).map((c:any)=>c.name);
 for(const bad of malformed) for(const prefix of ['',xml+' ']){
  const input=prefix+bad;
  assert.deepEqual(executable(input,'text'),prefix?['get_system_info']:[],input);
  assert.deepEqual(executable(input,'voice'),[],input);
  assert.ok(parse(input,'voice').some((c:any)=>c.parseError));
  assert.equal(strip(input),'',input);
  messages.length=0;executed.length=0;
  await run.call({turnEpoch:1,callIsStopped:false},input);
  assert.deepEqual(executed,[],input);assert.equal(messages.length,1,input);
 }
 for(const bad of [malformed[0],malformed[3],malformed[4],malformed[5],'[TOOL:web_search {']) for(const prefix of ['',xml+' ']){
  const input=prefix+bad+' [TOOL:lookup]';
  const expected=prefix?['get_system_info','lookup']:['lookup'];
  assert.deepEqual(executable(input,'text'),expected,input);
  assert.deepEqual(executable(input,'voice'),expected,input);
  assert.equal(strip(input),'',input);
  messages.length=0;executed.length=0;
  await run.call({turnEpoch:1,callIsStopped:false},input);
  assert.deepEqual(executed,expected,input);assert.equal(messages.length,1,input);
 }
 const valid=xml+' [TOOL:web_search '+JSON.stringify({query:'literal '+literal})+']';
 assert.deepEqual(executable(valid,'voice'),['get_system_info','web_search']);
 assert.deepEqual(executable(valid,'text'),['get_system_info','web_search']);
 assert.equal(strip(valid),'');
});

test('voice caller retains closed malformed XML diagnostics without bracket initiation',async()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function stripToolCalls(',a);
 const parserJs=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','ownSpec','externalTools',parserJs+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,()=>true,[]);
 const calling=fs.readFileSync(new URL('../src/lib/stores/calling.svelte.ts',import.meta.url),'utf8');
 const start=calling.indexOf('      let finalSpeech = speech || full;');
 const end=calling.indexOf('        finalSpeech = stripToolCalls(finalSpeech);',start)+'        finalSpeech = stripToolCalls(finalSpeech);'.length;
 assert.ok(start>=0&&end>start);
 const fragment=calling.slice(start,end)+'\n      }\n      return finalSpeech;';
 const wrapped='async function run(speech:string){'+fragment.replace("await import('../tools/registry')",'mockRegistry')+'}';
 const body=ts.transpileModule(wrapped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const malformed='<tool_call>{bad}</tool_call>';
 const messages:any[]=[];let executed=0;
 const bindings={mockRegistry:{parseToolCalls:parse,stripToolCalls:stream.stripToolXmlBlocks,isVoiceCallable:()=>true,executeTool:async()=>{executed++;return null}},full:'',toolsEnabled:true,baseMessages:[],liveOwner:null,myTurn:1,ttsStore:{},snapshot:{},char:{name:'Test'},signal:new AbortController().signal,enabledMap:{},voiceToolResultText:()=>'',sendViaActiveProvider:async(convo:any[])=>{messages.push(convo.at(-1));return{text:'Visible.'}}};
 const run=new Function(...Object.keys(bindings),body+'\nreturn run')(...Object.values(bindings));
 assert.equal(await run.call({turnEpoch:1,callIsStopped:false},malformed),'Visible.');
 assert.equal(executed,0);assert.equal(messages.length,1);
 assert.match(messages[0].content,/TOOL_ARGS_INVALID/);
 assert.match(messages[0].content,/XML_BAD_JSON/);
 assert.ok(parse(malformed,'text')[0].parseError);
});

test('cancelled bracket voice tool rounds cannot dispatch further tools or follow-up provider work',async()=>{
 const calling=fs.readFileSync(new URL('../src/lib/stores/calling.svelte.ts',import.meta.url),'utf8');
 const start=calling.indexOf('      let finalSpeech = speech || full;');
 const end=calling.indexOf('        finalSpeech = stripToolCalls(finalSpeech);',start)+'        finalSpeech = stripToolCalls(finalSpeech);'.length;
 const wrapped='async function run(speech:string){'+(calling.slice(start,end)+'\n      }\n      return finalSpeech;').replace("await import('../tools/registry')",'mockRegistry')+'}';
 const js=ts.transpileModule(wrapped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const xml='[TOOL:lookup]';
 for(const phase of ['tool','provider']){
  const ctx={turnEpoch:1,callIsStopped:false};
  const abort=new AbortController();let tools=0,providers=0;
  const cancel=()=>{ctx.turnEpoch++;abort.abort()};
  const bindings={mockRegistry:{parseToolCalls:()=>phase==='tool'?[{name:'lookup',args:{}},{name:'lookup',args:{}}]:[{name:'lookup',args:{}}],stripToolCalls:stream.stripToolXmlBlocks,isVoiceCallable:()=>true,executeTool:async()=>{tools++;if(phase==='tool'&&tools===1)cancel();return {ok:true}}},full:'',toolsEnabled:true,baseMessages:[],liveOwner:null,myTurn:1,ttsStore:{},snapshot:{},char:{name:'Test'},signal:abort.signal,enabledMap:{},voiceToolResultText:()=>'',sendViaActiveProvider:async()=>{providers++;if(phase==='provider'&&providers===1)cancel();return{text:xml}}};
  const run=new Function(...Object.keys(bindings),js+'\nreturn run')(...Object.values(bindings));
  await run.call(ctx,xml);
  assert.equal(tools,1,phase+' tool dispatch after cancellation');
  assert.equal(providers,phase==='tool'?0:1,phase+' provider request after cancellation');
 }
});

test('a malformed XML tail preserves valid preceding bracket and fenced calls',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function stripToolCalls(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','ownSpec','externalTools',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,(n:string)=>n==='check',[]);
 const fenced='\x60\x60\x60tool_call\n{"name":"check","arguments":{}}\n\x60\x60\x60';
 const calls=parse('[TOOL:get_system_info] '+fenced+' <tool_call>{"name":"hidden","arguments":{"value":"[TOOL:secret] '+fenced);
 assert.deepEqual(calls.filter((c:any)=>!c.parseError).map((c:any)=>c.name),['check','get_system_info']);
 assert.equal(calls.filter((c:any)=>c.parseError).length,1);
 assert.match(calls.find((c:any)=>c.parseError).parseError,/^XML_BAD_JSON/);
});

test('text fallback adapters omit incomplete XML diagnostics from tool requests',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function stripToolCalls(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','ownSpec','externalTools',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,()=>true,[]);
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 for(const raw of ['rawCombined','state.speech']){
  const start=chat.indexOf('      const textCalls = parseToolCalls('+raw+');');
  assert.ok(start>=0,raw);
  const end=chat.indexOf('\n      }',start)+'\n      }'.length;
  const code=chat.slice(start,end);
  const run=new Function('parseToolCalls','stripToolCalls','state','rawCombined','toolCalls',code+'\nreturn {toolCalls,text:state.speech}');
  const input='Visible. <tool_call>{"name":"lookup","arguments":{"value":"oops}}</tool_call>';
  assert.deepEqual(run(parse,stream.stripToolXmlBlocks,{speech:input},input,[]),{toolCalls:[],text:'Visible. '});
 }
});

test('completed prior-turn audio attaches to the same unchanged message but not a replaced message or switched context',async()=>{
 const chat=fs.readFileSync(new URL('../src/lib/stores/chat.svelte.ts',import.meta.url),'utf8');
 const a=chat.indexOf('  private async completeLiveTts('),b=chat.indexOf('  private buildSortedSessionMessages(',a);
 assert.ok(a>=0&&b>a);
 const js=ts.transpileModule(chat.slice(a,b).trim().replace(/^private async /,'async function '),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const changed of ['next turn','new variant','new chat','replacement']){
  let finish!:(v:any)=>void;
  const saved:any[]=[];
  const charMessage={id:'old',text:'prior reply',current_variant_id:'default',senderName:'Test',isStreaming:false,tts_audio:[]};
  const ctx={activeCharacter:{name:'Test'},messages:[charMessage],ttsExpandMacros(){throw Error('stale fallback')},autoSpeakCharacter(){throw Error('stale replay')}};
  const charactersStore={activeShard:{character_name:'Test',current_chat:'chat1'},attachLiveMessageAudioIfCurrent:async(...args:any[])=>{saved.push(args);return true}};
  const bindings={ttsStore:{finishLiveStream:()=>new Promise(r=>{finish=r})},charactersStore,broadcastWebBridgeEvent:()=>{},appLogger:{warn(){}}};
  let epoch=1;
  const func=new Function(...Object.keys(bindings),js+'\nreturn completeLiveTts')(...Object.values(bindings));
  const active=func.call(ctx,charMessage,{id:'old',epoch:1},()=>epoch===1);
  epoch=2;
  if(changed==='new variant')charMessage.current_variant_id='v2';
  if(changed==='new chat')charactersStore.activeShard.current_chat='chat2';
  if(changed==='replacement')ctx.messages=[{...charMessage}];
  if(changed==='next turn')ctx.messages.push({id:'new',text:'next reply',current_variant_id:'default',senderName:'Test',isStreaming:true,tts_audio:[]});
  finish({status:'completed',audioPath:'prior.wav',played:true});
  await active;
  if(changed==='next turn'){
   assert.deepEqual(charMessage.tts_audio,['prior.wav']);
   assert.deepEqual(saved,[['Test','chat1','old','default','prior reply',[],'prior.wav']]);
  }else{
   assert.deepEqual(charMessage.tts_audio,[],changed);
   assert.deepEqual(saved,[],changed);
  }
 }
});

test('late native audio persistence cannot overwrite a changed variant or a newer recording',async()=>{
 const chat=fs.readFileSync(new URL('../src/lib/stores/chat.svelte.ts',import.meta.url),'utf8');
 const a=chat.indexOf('  private async completeLiveTts('),b=chat.indexOf('  private buildSortedSessionMessages(',a);
 const js=ts.transpileModule(chat.slice(a,b).trim().replace(/^private async /,'async function '),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const change of ['variant','text','audio','none']){
  const msg={id:'old',text:'prior reply',current_variant_id:'default',senderName:'Test',isStreaming:false,tts_audio:[] as string[]};
  const persisted={text:'prior reply',variant:'default',audio:[] as string[]};
  let release!:()=>void,entered!:()=>void;
  const wait=new Promise<void>(r=>{release=r});
  const started=new Promise<void>(r=>{entered=r});
  const oldWrite=async(_c:string,_m:string,_k:string,value:string[])=>{entered();await wait;persisted.audio=value;return true};
  const attach=async(_c:string,_chat:string,_id:string,expectedVariant:string,expectedText:string,expectedAudio:string[],path:string)=>{
   entered();await wait;
   if(persisted.variant!==expectedVariant||persisted.text!==expectedText||JSON.stringify(persisted.audio)!==JSON.stringify(expectedAudio))return false;
   persisted.audio=[path];return true;
  };
  const charactersStore={activeShard:{character_name:'Test',current_chat:'chat1'},attachLiveMessageAudioIfCurrent:attach};
  const bindings={ttsStore:{finishLiveStream:async()=>({status:'completed',audioPath:'old.wav',played:true})},charactersStore,setMessageExtra:oldWrite,broadcastWebBridgeEvent:()=>{},appLogger:{warn(){}}};
  const func=new Function(...Object.keys(bindings),js+'\nreturn completeLiveTts')(...Object.values(bindings));
  const active=func.call({activeCharacter:{name:'Test'},messages:[msg]},msg,{id:'old',epoch:1},()=>true);
  await started;
  if(change==='variant'){persisted.variant='v2';msg.current_variant_id='v2'}
  if(change==='text'){persisted.text='edited';msg.text='edited'}
  if(change==='audio'){persisted.audio=['new.wav'];msg.tts_audio=['new.wav']}
  release();await active;
  const expected=change==='none'?['old.wav']:change==='audio'?['new.wav']:[];
  assert.deepEqual(persisted.audio,expected,change+' native state');
  assert.deepEqual(msg.tts_audio,expected,change+' local state');
 }
});

test('a fast regeneration recording waits for the new variant persistence before attaching',async()=>{
 const chat=fs.readFileSync(new URL('../src/lib/stores/chat.svelte.ts',import.meta.url),'utf8');
 const a=chat.indexOf('  private async completeLiveTts('),b=chat.indexOf('  private buildSortedSessionMessages(',a);
 const js=ts.transpileModule(chat.slice(a,b).trim().replace(/^private async /,'async function '),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 let admit!:(ok:boolean)=>void;
 const variantPersisted=new Promise<boolean>(r=>{admit=r});
 const msg={id:'old',text:'new reply',current_variant_id:'regen_0',senderName:'Test',isStreaming:false,tts_audio:[] as string[]};
 let writes=0;
 const charactersStore={activeShard:{character_name:'Test',current_chat:'chat1'},attachLiveMessageAudioIfCurrent:async()=>{writes++;return true}};
 const bindings={ttsStore:{finishLiveStream:async()=>({status:'completed',audioPath:'new.wav',played:true})},charactersStore,setMessageExtra:async()=>{writes++},broadcastWebBridgeEvent:()=>{},appLogger:{warn(){}}};
 const func=new Function(...Object.keys(bindings),js+'\nreturn completeLiveTts')(...Object.values(bindings));
 const active=func.call({activeCharacter:{name:'Test'},messages:[msg]},msg,{id:'old',epoch:1},()=>true,variantPersisted);
 await new Promise(r=>setImmediate(r));
 assert.equal(writes,0);
 admit(true);
 await active;
 assert.equal(writes,1);assert.deepEqual(msg.tts_audio,['new.wav']);
});

test('live audio attachment shares the shard write queue and mirrors only a still-current recording',async()=>{
 const source=fs.readFileSync(new URL('../src/lib/stores/characters.svelte.ts',import.meta.url),'utf8');
 const helperStart=source.indexOf('function clearShardMessageAudio('),helperEnd=source.indexOf('const SHARDS_MIRROR_KEY',helperStart);
 const a=source.indexOf('  async attachLiveMessageAudioIfCurrent('),b=source.indexOf('  async reloadActiveShard(',a);
 const q=source.indexOf('  private enqueueWrite<'),qe=source.indexOf('  activeCharacter =',q);
 const wrapper=source.slice(helperStart,helperEnd)+source.slice(q,qe).trim().replace(/^private /,'function ')+source.slice(a,b).trim().replace(/^async /,'async function ');
 const js=ts.transpileModule(wrapper,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const change of [false,true]){
  let release!:(result:boolean)=>void,entered!:()=>void;
  const started=new Promise<void>(r=>{entered=r});
  const pending=new Promise<boolean>(r=>{release=r});
  const bindings={setMessageAudioIfCurrent:async()=>{entered();return pending}};
  const real=new Function(...Object.keys(bindings),js+'\nreturn {enqueueWrite,attachLiveMessageAudioIfCurrent,clearShardMessageAudio}')(...Object.values(bindings));
  const msg={message_id:'m',current_variant_id:'default',variants:[{variant_id:'default',text:'old'},{variant_id:'v2',text:'new'}],extra:{tts_audio:[] as string[]}} as any;
  const shard={character_name:'Test',current_chat:'chat1',chats:{chat1:{chat_content:{m:msg}}}};
  const ctx={activeShard:shard,resolveShardName:()=> 'Test',writeQueue:Promise.resolve(),enqueueWrite:real.enqueueWrite};
  const attachment=real.attachLiveMessageAudioIfCurrent.call(ctx,'Test','chat1','m','default','old',[],'old.wav');
  await started;
  if(change){msg.current_variant_id='v2';real.clearShardMessageAudio(msg)}
  let saved:any;
  const save=ctx.enqueueWrite(async()=>{saved=(msg.tts_audio||msg.extra.tts_audio||[]).slice()});
  release(true); // Native write won before the newer queued variant save.
  assert.equal(await attachment,!change);
  await save;
  assert.deepEqual(saved,change?[]:['old.wav']);
 }
});

for(const raw of ['rawCombined','state.speech']) test(raw+' text adapter preserves valid prefix calls but never executes malformed ones',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 assert.ok(a>=0&&b>a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,(name:string)=>name==='get_system_info',[]);
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 const incomplete='<tool_call>{"name":"unfinished';
 const malformed='Visible. [TOOL:get_system_info {bad}] '+incomplete;
 const valid='Visible. [TOOL:get_system_info {"scope":"system"}] '+incomplete;
 const expectedCall={id:'call_0',name:'get_system_info',args_json:'{"scope":"system"}',args:{scope:'system'}};
 // Voice callers retain the diagnostic entries, including the precise
 // reason the preceding bracket call cannot execute.
 const diagnostics=parse(malformed);
 assert.equal(diagnostics.length,2);
 assert.ok(diagnostics.every((c:any)=>c.parseError));
 assert.ok(diagnostics.some((c:any)=>c.name==='get_system_info'&&c.parseError.startsWith('ARGS_BAD_JSON')));
 assert.ok(diagnostics.some((c:any)=>c.incompleteXml));
  const start=chat.indexOf('      const textCalls = parseToolCalls('+raw+');');
  assert.ok(start>=0,raw);
  const end=chat.indexOf('\n      }',start)+'\n      }'.length;
  const code=chat.slice(start,end);
  const run=new Function('parseToolCalls','stripToolCalls','state','rawCombined','toolCalls',code+'\nreturn {toolCalls,text:state.speech}');
  assert.deepEqual(run(parse,strip,{speech:malformed},malformed,[]),{toolCalls:[],text:'Visible.'},raw+' malformed bracket');
  assert.deepEqual(run(parse,strip,{speech:valid},valid,[]),{toolCalls:[expectedCall],text:'Visible.'},raw+' valid bracket');
  const mixed='Visible. [TOOL:get_system_info {bad}] [TOOL:get_system_info {"scope":"system"}] '+incomplete;
  assert.deepEqual(run(parse,strip,{speech:mixed},mixed,[]),{toolCalls:[expectedCall],text:'Visible.'},raw+' mixed prefix');
});

test('tool loop never resurrects stripped tool markup but retains ordinary callback fallback',async()=>{
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 const a=chat.indexOf('export async function runToolLoop('),b=chat.indexOf('function toolNeedsApproval(',a);
 const js=ts.transpileModule(chat.slice(a,b).replace('export async function','async function'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const kind of ['openai','anthropic-sse'])for(const sanitized of [true,false]){
  const raw=sanitized?'[TOOL:get_system_info {bad}] <tool_call>{"name":"unfinished':'Ordinary callback fallback.';
  let requests=0,executions=0;
  const fetch=async(_e:unknown,_h:unknown,_p:unknown,cb:any)=>{requests++;cb.onText(raw,raw);return{text:'',thought:'',strippedToolMarkup:sanitized,toolCalls:[]}};
  const deps={resolveActiveProvider:()=>({kind,method:'Local LLM',headers:{},model:'mock'}),safeEnabledToolIds:()=>['check'],MAX_TOOL_LOOP_ITERATIONS:2,hasImagePart:()=>false,estimatePromptTokens:()=>1,clampGenerationTokens:()=>100,toOpenAIFunctionsWithExternal:()=>[],requestSampling:(x:unknown)=>x,toAnthropicPayload:()=>({}),toAnthropicToolsWithExternal:()=>[],fetchOpenAiSse:fetch,fetchAnthropicSse:fetch,looksLikeContextOverflow:()=>false};
  const run=new Function(...Object.keys(deps),js+'\nreturn runToolLoop')(...Object.values(deps));
  const visible:string[]=[];
  const result=run([],{}, {onText:(_delta:string,full:string)=>visible.push(full)},{enabledTools:['check'],maxIterations:2,execute:async()=>{executions++;return {ok:true}}});
  if(sanitized){await assert.rejects(result,/Empty response/,kind);assert.equal(visible.at(-1),'',kind+' must clear rejected markup before reporting failure')}
  else assert.equal((await result).text,raw,kind);
  assert.equal(requests,1);assert.equal(executions,0);
 }
});

test('literal XML opening tags inside valid bracket and fenced JSON remain part of tool arguments',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,(name:string)=>name==='get_system_info',[]);
 const args={value:'a quoted "literal <tool_call> marker'};
 const bracket='[TOOL:get_system_info '+JSON.stringify(args)+']';
 const body=JSON.stringify({name:'get_system_info',arguments:args});
 const fenced='\x60\x60\x60tool_call\n'+body+'\n\x60\x60\x60';
 const jsonFence='\x60\x60\x60json\n'+body+'\n\x60\x60\x60';
 for(const valid of [bracket,fenced,jsonFence]){
  const input='Before. '+valid+' After.';
  assert.deepEqual(parse(input),[{name:'get_system_info',args,hasArgs:true}],valid);
  assert.equal(strip(input),'Before. After.',valid);
  const malformed=input+' <tool_call>{"name":"unfinished [TOOL:secret]';
  const calls=parse(malformed);
  assert.deepEqual(calls.filter((c:any)=>!c.parseError),[{name:'get_system_info',args,hasArgs:true}]);
  assert.equal(calls.filter((c:any)=>c.incompleteXml).length,1);
  assert.equal(strip(malformed),'Before. After.');
 }
});

test('accepted recording survives a selected-chat switch within the same shard write queue',async()=>{
 const source=fs.readFileSync(new URL('../src/lib/stores/characters.svelte.ts',import.meta.url),'utf8');
 const helperStart=source.indexOf('function clearShardMessageAudio('),helperEnd=source.indexOf('const SHARDS_MIRROR_KEY',helperStart);
 const a=source.indexOf('  async attachLiveMessageAudioIfCurrent('),b=source.indexOf('  async reloadActiveShard(',a);
 const q=source.indexOf('  private enqueueWrite<'),qe=source.indexOf('  activeCharacter =',q);
 const wrapper=source.slice(helperStart,helperEnd)+source.slice(q,qe).trim().replace(/^private /,'function ')+source.slice(a,b).trim().replace(/^async /,'async function ');
 const js=ts.transpileModule(wrapper,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 let release!:(result:boolean)=>void,entered!:()=>void;
 const started=new Promise<void>(r=>{entered=r});
 const pending=new Promise<boolean>(r=>{release=r});
 const bindings={setMessageAudioIfCurrent:async()=>{entered();return pending}};
 const real=new Function(...Object.keys(bindings),js+'\nreturn {enqueueWrite,attachLiveMessageAudioIfCurrent}')(...Object.values(bindings));
 const oldMessage={message_id:'m',current_variant_id:'default',variants:[{variant_id:'default',text:'old'}]} as any;
 const otherMessage={message_id:'m',current_variant_id:'default',variants:[{variant_id:'default',text:'other'}]} as any;
 const shard={character_name:'Test',current_chat:'chat1',chats:{chat1:{chat_content:{m:oldMessage}},chat2:{chat_content:{m:otherMessage}}}};
 const ctx={activeShard:shard,resolveShardName:()=> 'Test',writeQueue:Promise.resolve(),enqueueWrite:real.enqueueWrite};
 const attachment=real.attachLiveMessageAudioIfCurrent.call(ctx,'Test','chat1','m','default','old',[],'old.wav');
 await started;
 shard.current_chat='chat2';
 let saved:any;
 const save=ctx.enqueueWrite(async()=>{saved=oldMessage.tts_audio});
 release(true);
 assert.equal(await attachment,true);await save;
 assert.deepEqual(saved,['old.wav']);
 assert.equal(otherMessage.tts_audio,undefined);
});

test('accepted recording reconciles a freshly loaded same-character shard snapshot',async()=>{
 const source=fs.readFileSync(new URL('../src/lib/stores/characters.svelte.ts',import.meta.url),'utf8');
 const helperStart=source.indexOf('function clearShardMessageAudio('),helperEnd=source.indexOf('const SHARDS_MIRROR_KEY',helperStart);
 const a=source.indexOf('  async attachLiveMessageAudioIfCurrent('),b=source.indexOf('  async reloadActiveShard(',a);
 const q=source.indexOf('  private enqueueWrite<'),qe=source.indexOf('  activeCharacter =',q);
 const wrapper=source.slice(helperStart,helperEnd)+source.slice(q,qe).trim().replace(/^private /,'function ')+source.slice(a,b).trim().replace(/^async /,'async function ');
 const js=ts.transpileModule(wrapper,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const scenario of ['unchanged','already persisted','changed variant','changed text','new recording','different character']){
 let release!:(result:boolean)=>void,entered!:()=>void;
 const started=new Promise<void>(r=>{entered=r});
 const pending=new Promise<boolean>(r=>{release=r});
 const bindings={setMessageAudioIfCurrent:async()=>{entered();return pending}};
 const real=new Function(...Object.keys(bindings),js+'\nreturn {enqueueWrite,attachLiveMessageAudioIfCurrent}')(...Object.values(bindings));
 const oldMessage={message_id:'m',current_variant_id:'default',variants:[{variant_id:'default',text:'old'}]} as any;
 const otherMessage={message_id:'m',current_variant_id:'default',variants:[{variant_id:'default',text:'other'}]} as any;
 const shard={character_name:'Test',current_chat:'chat1',chats:{chat1:{chat_content:{m:oldMessage}},chat2:{chat_content:{m:otherMessage}}}};
 const ctx={activeShard:shard,resolveShardName:()=> ctx.activeShard.character_name,writeQueue:Promise.resolve(),enqueueWrite:real.enqueueWrite};
 const attachment=real.attachLiveMessageAudioIfCurrent.call(ctx,'Test','chat1','m','default','old',[],'old.wav');
 await started;
 const replacement=structuredClone(shard);
 ctx.activeShard=replacement;
 replacement.current_chat='chat2';
 const current=replacement.chats.chat1.chat_content.m;
 if(scenario==='already persisted') current.tts_audio=['old.wav'];
 if(scenario==='changed variant') current.current_variant_id='changed';
 if(scenario==='changed text') current.variants[0].text='changed';
 if(scenario==='new recording') current.tts_audio=['new.wav'];
 if(scenario==='different character') replacement.character_name='Other';
 let saved:any;
 const save=ctx.enqueueWrite(async()=>{saved=(replacement.chats.chat1.chat_content.m as any).tts_audio});
 release(true);
 const accepted=scenario==='unchanged'||scenario==='already persisted';
 assert.equal(await attachment,accepted,scenario);await save;
 assert.deepEqual(saved,accepted?['old.wav']:scenario==='new recording'?['new.wav']:undefined,scenario);
 assert.equal(replacement.chats.chat2.chat_content.m.tts_audio,undefined);
 assert.equal(oldMessage.tts_audio,undefined);
 }
});

test('both SSE adapters mark only output that was actually stripped',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,()=>true,[]);
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 for(const provider of ['fetchOpenAiSse','fetchAnthropicSse']){
  const start=chat.indexOf('    const beforeToolStrip = state.speech;',chat.indexOf('export async function '+provider+'('));
  const end=chat.indexOf('\n    };',chat.indexOf('    return {',start))+'\n    };'.length;
  assert.ok(start>=0&&end>start);
  const code=chat.slice(start,end);
  const run=new Function('state','parseToolCalls','stripToolCalls','toolCollector','toolSlots',code);
  const result=run({speech:'<tool_call>{"name":"unfinished',thought:''},parse,strip,{finish:()=>[]},[]);
  assert.deepEqual(result,{text:'',thought:'',strippedToolMarkup:true},provider);
  assert.deepEqual(run({speech:'Ordinary reply.',thought:''},parse,strip,{finish:()=>[]},[]),{text:'Ordinary reply.',thought:''},provider);
 }
});

for(const wrapper of ['tool_call fence','json fence','XML','bracket']) test(wrapper+' keeps nested call delimiters literal for shared voice parser and both text adapters',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,(name:string)=>['web_search','get_system_info'].includes(name),[]);
 const args={query:'literal <tool_call> [TOOL:get_system_info]'};
 const body=JSON.stringify({name:'web_search',arguments:args});
 const ticks='\x60\x60\x60';
 const outer=wrapper==='XML'?'<tool_call>'+body+'</tool_call>':wrapper==='bracket'?'[TOOL:web_search '+JSON.stringify(args)+']':ticks+(wrapper==='json fence'?'json':'tool_call')+'\n'+body+'\n'+ticks;
 const expected={name:'web_search',args,hasArgs:true};
 const adjacent={name:'get_system_info',args:{},hasArgs:false};
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 const providers=['fetchOpenAiSse','fetchAnthropicSse'];
 for(const withAdjacent of [false,true]){
  const input='Before. '+outer+(withAdjacent?' [TOOL:get_system_info]':'')+' After.';
  const calls=withAdjacent?[expected,adjacent]:[expected];
  const results:any={shared:parse(input),stripped:strip(input)};
  const wanted:any={shared:calls,stripped:'Before. After.'};
  for(const provider of providers){
   const start=chat.indexOf('    const beforeToolStrip = state.speech;',chat.indexOf('export async function '+provider+'('));
   const end=chat.indexOf('\n    };',chat.indexOf('    return {',start))+'\n    };'.length;
   const run=new Function('state','parseToolCalls','stripToolCalls','toolCollector','toolSlots',chat.slice(start,end));
   results[provider]=run({speech:input,thought:''},parse,strip,{finish:()=>[]},[]);
   wanted[provider]={text:'Before. After.',thought:'',strippedToolMarkup:true,toolCalls:calls.map((c,i)=>({id:'call_'+i,name:c.name,args_json:JSON.stringify(c.args),args:c.args}))};
  }
  assert.deepEqual(results,wanted,'shared parser and both adapters must not dispatch a literal');
 }
});

test('a literal closing fence inside tool JSON cannot hide the containing call or consume an adjacent real fence',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,()=>true,[]);
 const ticks='\x60\x60\x60';
 const args={query:'literal '+ticks+'json [TOOL:get_system_info] <tool_call> '+ticks+' end'};
 const body=JSON.stringify({name:'web_search',arguments:args});
 const first=ticks+'tool_call\n'+body+'\n'+ticks;
 const second=ticks+'tool_call\n{"name":"get_system_info","arguments":{}}\n'+ticks;
 const input='Before. '+first+' '+second+' After.';
 assert.deepEqual(parse(input),[{name:'web_search',args,hasArgs:true},{name:'get_system_info',args:{},hasArgs:true}]);
 assert.equal(strip(input),'Before. After.');
});

test('ordinary fenced Markdown protects delimiter examples without dispatching them',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,(n:string)=>['get_system_info','web_search'].includes(n),[]);
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 const adapters=['fetchOpenAiSse','fetchAnthropicSse'].map(provider=>{
  const start=chat.indexOf('    const beforeToolStrip = state.speech;',chat.indexOf('export async function '+provider+'('));
  const end=chat.indexOf('\n    };',chat.indexOf('    return {',start))+'\n    };'.length;
  return new Function('state','parseToolCalls','stripToolCalls','toolCollector','toolSlots',chat.slice(start,end));
 });
 const f='\x60\x60\x60', four=f+'\x60', tilde='~~~';
 const literal='[TOOL:get_system_info] <tool_call>{"name":"get_system_info"}</tool_call>';
 const json='{"name":"get_system_info"}';
 const ordinary=(lang:string,body:string,delim=f)=>delim+lang+'\n'+body+'\n'+delim;
 const cases=[
  ['reported closing/opening crossover',ordinary('text','Example A')+'\n'+json+'\n'+ordinary('text','Example B')],
  ['mixed programming languages',ordinary('python','print("A")')+'\n'+json+'\n'+ordinary('javascript','console.log("B")')],
  ['plain ordinary fence crossover',ordinary('','Example A')+'\n'+json+'\n'+ordinary('','Example B')],
  ['literal calls in text fence',ordinary('text',literal)],
  ['literal calls in true plain fence',ordinary('',literal)],
  ['ordinary code with internal backticks',ordinary('python','print("'+f+'")\n'+literal)],
  ['four-backtick fence protects shorter nested tool fence',ordinary('markdown',ordinary('tool_call',json)+'\n'+literal,four)],
  ['tilde fence protects literal tool calls',ordinary('text',literal,tilde)],
  ['unterminated text fence',f+'text\n'+literal],
  ['unterminated plain fence',f+'\nExample\n'+literal],
  ['unterminated ordinary nested fence',four+'markdown\n'+ordinary('tool_call',json)+'\n'+literal],
  ['unknown JSON fence',ordinary('json',JSON.stringify({name:'not_a_tool',arguments:{example:literal}}))],
  ['inline multiline ordinary fence with code-string backticks','Before. '+ordinary('python','print("'+f+'")\n'+literal)+' After.'],
  ['CRLF ordinary block crossover',(ordinary('text','Example A')+'\n'+json+'\n'+ordinary('text','Example B')).replaceAll('\n','\r\n')],
  ['longer ordinary closing delimiter',f+'text\n'+literal+'\n'+four],
  ['plain Markdown JSON without an actual closing line',f+'\n'+json+'\n'+f+' text\nExample B\n'+f],
 ];
 for(const [name,input] of cases){
  const actual={parsed:parse(input),visible:strip(input),sse:adapters.map(run=>run({speech:input,thought:''},parse,strip,{finish:()=>[]},[]))};
  const expected={parsed:[],visible:input,sse:[{text:input,thought:''},{text:input,thought:''}]};
  assert.deepEqual(actual,expected,name);
 }
 const opaque=ordinary('text','  '+literal+'\n'+json);
 const realArgs={query:'literal <tool_call> [TOOL:get_system_info] '+f+' marker'};
 const realFence=ordinary('tool_call',JSON.stringify({name:'web_search',arguments:realArgs}));
 const adjacent=opaque+'\n'+realFence+'\n[TOOL:get_system_info]';
 assert.deepEqual(parse(adjacent),[{name:'web_search',args:realArgs,hasArgs:true},{name:'get_system_info',args:{},hasArgs:false}]);
 assert.equal(strip(adjacent),opaque);
 assert.deepEqual(parse(ordinary('',json)),[{name:'get_system_info',args:{},hasArgs:true}],'legacy unlabeled tool fence');
 const malformed=opaque+'\n<tool_call>{"name":"unfinished';
 assert.equal(parse(malformed).length,1);
 assert.ok(parse(malformed)[0].incompleteXml);
 assert.equal(strip(malformed),opaque);
});

test('paired inline code spans keep tool examples literal without swallowing real adjacent calls',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,(n:string)=>['get_system_info','web_search'].includes(n),[]);
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 const adapters=['fetchOpenAiSse','fetchAnthropicSse'].map(provider=>{
  const start=chat.indexOf('    const beforeToolStrip = state.speech;',chat.indexOf('export async function '+provider+'('));
  const end=chat.indexOf('\n    };',chat.indexOf('    return {',start))+'\n    };'.length;
  return new Function('state','parseToolCalls','stripToolCalls','toolCollector','toolSlots',chat.slice(start,end));
 });
 const t='\x60', d=t+t, f=d+t;
 const example='[TOOL:get_system_info]';
 const xml='<tool_call>{"name":"get_system_info"}</tool_call>';
 const incomplete='<tool_call>{"name":"unfinished';
 const real='[TOOL:web_search {"query":"real"}]';
 const valid={name:'web_search',args:{query:'real'},hasArgs:true};
 const opaqueCases=[
  ['reported single tick','Use '+t+example+t+' as an example.'],
  ['double ticks with a literal single tick','Use '+d+'literal '+t+' '+example+d+' as an example.'],
  ['single ticks ignore longer nested runs','Use '+t+'literal '+d+' '+example+t+' as an example.'],
  ['complete XML example','Use '+d+xml+d+' as an example.'],
  ['incomplete XML example','Use '+t+incomplete+t+' as an example.'],
  ['triple inline example','Use '+f+example+f+' as an example.'],
  ['multiline triple inline JSON example','Use '+f+'{\n  "name":"get_system_info"\n}'+f+' as an example.'],
  ['multiline triple inline labeled JSON example','Use '+f+'json {\n  "name":"get_system_info"\n}'+f+' as an example.'],
  ['multiline triple inline explicit tool example','Use '+f+'tool_call {\n  "name":"get_system_info"\n}'+f+' as an example.'],
  ['triple inline JSON example','Use '+f+'{"name":"get_system_info"}'+f+' as an example.'],
  ['triple inline labeled JSON example','Use '+f+'json {"name":"get_system_info"}'+f+' as an example.'],
  ['triple inline explicit syntax example','Use '+f+'tool_call {"name":"get_system_info"}'+f+' as an example.'],
  ['line-leading triple inline example',f+example+f+' is an example.'],
  ['multiline inline span','Use '+t+'line one\n'+example+t+' as an example.'],
  ['multiline inline span with an invalid block-fence info string','Use '+t+'line one\n'+f+'literal '+example+t+' as an example.'],
 ];
 for(const [name,input] of opaqueCases){
  const result={parsed:parse(input),visible:strip(input),sse:adapters.map(run=>run({speech:input,thought:''},parse,strip,{finish:()=>[]},[]))};
  assert.deepEqual(result,{parsed:[],visible:input,sse:[{text:input,thought:''},{text:input,thought:''}]},name);
  const adjacent=input+' '+real;
  const mapped={text:input,thought:'',strippedToolMarkup:true,toolCalls:[{id:'call_0',name:'web_search',args_json:'{"query":"real"}',args:{query:'real'}}]};
  assert.deepEqual(parse(adjacent),[valid],name+' adjacent real call');
  assert.equal(strip(adjacent),input);
  for(const run of adapters)assert.deepEqual(run({speech:adjacent,thought:''},parse,strip,{finish:()=>[]},[]),mapped,name);
 }
 for(const [name,input] of [
  ['unmatched single','Unmatched '+t+' punctuation '+real],
  ['unmatched double','Unmatched '+d+' punctuation '+real],
  ['unmatched triple','Unmatched '+f+' punctuation '+real],
  ['mismatched runs','Unmatched '+t+' punctuation '+real+' '+d],
  ['mismatched longer closer','Unmatched '+f+' punctuation '+real+' '+f+t],
  ['separate paragraphs','Unmatched '+t+' punctuation\n\n'+real+' '+t],
  ['escaped opener','Escaped '+String.fromCharCode(92)+t+' punctuation '+real+' '+t],
 ]){
  assert.deepEqual(parse(input),[valid],name);
  for(const run of adapters){
   const result=run({speech:input,thought:''},parse,strip,{finish:()=>[]},[]);
   assert.deepEqual(result.toolCalls,[{id:'call_0',name:'web_search',args_json:'{"query":"real"}',args:{query:'real'}}],name);
  }
 }
 const toolFence=f+'tool_call\n{"name":"web_search","arguments":{"query":"real"}}\n'+f;
 assert.deepEqual(parse(toolFence),[valid],'genuine tool fence remains executable');
 const inlineExplicit='Example '+f+'tool_call {"name":"get_system_info"}'+f+'.';
 const adjacentFence=inlineExplicit+'\n'+toolFence;
 assert.deepEqual(parse(adjacentFence),[valid]);
 assert.equal(strip(adjacentFence),inlineExplicit,'inline example must survive a following multiline reply');
 assert.deepEqual(parse('Unmatched '+t+' punctuation\n'+toolFence+'\n'+t),[valid],'unmatched inline opener cannot swallow a genuine tool fence');
});

test('invalid explicit tool fences are sanitized without becoming executable calls',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,()=>true,[]);
 const chat=fs.readFileSync(new URL('../src/lib/api/chat-client.ts',import.meta.url),'utf8');
 const fence='\x60\x60\x60tool_call\n{bad JSON}\n\x60\x60\x60';
 const input='Visible.\n'+fence;
 assert.ok(parse(input).some((c:any)=>c.parseError));
 assert.equal(strip(input),'Visible.');
 for(const provider of ['fetchOpenAiSse','fetchAnthropicSse']){
  const start=chat.indexOf('    const beforeToolStrip = state.speech;',chat.indexOf('export async function '+provider+'('));
  const end=chat.indexOf('\n    };',chat.indexOf('    return {',start))+'\n    };'.length;
  const run=new Function('state','parseToolCalls','stripToolCalls','toolCollector','toolSlots',chat.slice(start,end));
  assert.deepEqual(run({speech:input,thought:''},parse,strip,{finish:()=>[]},[]),{text:'Visible.',thought:'',strippedToolMarkup:true},provider);
 }
});

test('malformed bracket pre-scan and stripping remain bounded with repeated unmatched arguments',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('function extractBalancedObject('),b=registry.indexOf('export function voiceCallableTools(',a);
 const js=ts.transpileModule(registry.slice(a,b).replaceAll('export function','function').replace('export interface','interface'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {parse,strip}=new Function('findHiddenXmlClose','stripToolXmlBlocks','ownSpec','externalTools',js+'\nreturn {parse:parseToolCalls,strip:stripToolCalls}')(stream.findHiddenXmlClose,stream.stripToolXmlBlocks,()=>true,[]);
 const repeated='[TOOL:x {'.repeat(10000);
 const start=performance.now();
 const diagnostics=parse(repeated);strip(repeated);
 const ms=performance.now()-start;
 assert.ok(ms<1200,`90k malformed argument parse/strip took ${Math.round(ms)} ms`);
 assert.equal(diagnostics.length,8);
 const valid='[TOOL:web_search '+JSON.stringify({query:'preserve " literal { and }'})+']';
 const after=parse('[TOOL:x { '+valid);
 assert.equal(after[0].parseError,'UNTERMINATED_ARGS');
 assert.equal(after[1].name,'web_search');
 assert.equal(after[1].args.query,'preserve " literal { and }');
});

test('persistent message invalidation supplies the origin chat explicitly, not a generation token',async()=>{
 const calls:any[]=[];
 const invalidate=method<Function>('  async invalidateMessageAudio(','  async stop(',{ttsDeleteMessageAudio:async(...args:any[])=>{calls.push(args)}});
 await invalidate.call({},'Test','same','origin');
 assert.deepEqual(calls,[['Test','same',undefined,'origin']]);
 const chat=fs.readFileSync(new URL('../src/lib/stores/chat.svelte.ts',import.meta.url),'utf8');
 assert.equal((chat.match(/invalidateMessageAudio\(this\.activeCharacter\.name, msgId, this\.activeChatId\)/g)||[]).length,3,'edit, regenerate and cycle must identify the origin chat');
});

test('actual chat imports retain audio paths independently of logical message IDs',async()=>{
 const chat=fs.readFileSync(new URL('../src/lib/stores/chat.svelte.ts',import.meta.url),'utf8');
 const a=chat.indexOf('  async importChatSession('),b=chat.indexOf('  async renameChatSession(',a);
 const js=ts.transpileModule(chat.slice(a,b).trim().replace(/^async /,'async function '),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const recording='C:/Synthetic/Audio/sow_mix_v1_example.wav';
 const shard={character_name:'Synthetic fixture',current_chat:'origin',chats:{origin:{chat_content:{original:{message_id:'original',tts_audio:[recording]}}}}};
 const saves:any[]=[];
 const bindings={charactersStore:{activeShard:shard,saveActiveShard:async()=>{saves.push(structuredClone(shard))}},migrateVariablesState:()=>({state:{}}),seedVariablesState:()=>({})};
 const run=new Function(...Object.keys(bindings),js+'\nreturn importChatSession')(...Object.values(bindings));
 const ctx={abortActiveTurn(){},openCharacterChat:async()=>{}};
 const importedFlat={message_id:'different-flat',tts_audio:[recording]};
 const importedNested={message_id:'different-nested',extra:{tts_audio:[recording]}};
 const flatId=await run.call(ctx,{chat_name:'flat',chat_content:{'different-flat':importedFlat}});
 const nestedId=await run.call(ctx,{chat_name:'nested',messages:[importedNested]});
 assert.deepEqual(saves[0].chats[flatId].chat_content['different-flat'],importedFlat);
 assert.deepEqual(saves[1].chats[nestedId].chat_content['different-nested'],importedNested);
 assert.equal(saves[1].chats.origin.chat_content.original.tts_audio[0],recording);
});

test('full mixed synthesis does not attach or play into a newly selected chat',async()=>{
 let resolve!:(x:any)=>void; const pending=new Promise<any>(r=>{resolve=r});
 let current=true,legacyWrites=0,attached=0,playbacks=0;const requests:any[]=[];
 const speak=method<Function>('  async speakMessage(','  async replayMessage(',{
  ...dual,...stream,filterVoicingText:(s:string)=>s,splitTtsChunks:()=>[],clampVolume:()=>100,
  isTauri:()=>true,ttsSpeak:(...args:any[])=>{requests.push(args);return pending},setMessageExtra:async()=>{legacyWrites++},appLogger:{info(){}},console:{warn(){}}
 });
 const ctx={speakEpoch:0,browserEpoch:0,cancelLiveStream(){},cacheText(){},stopAudio(){},synthesizingMessageId:null,toastBackendError(){},playFile:async()=>{playbacks++;return true}};
 const owner={characterName:'origin-character',isCurrent:()=>current,attach:async()=>{attached++;return true}};
 const run=speak.call(ctx,'sender-display-name','shared-id','She smiles. "Hello!"',{...opts,mixedAudioOwner:owner});
 current=false;resolve({success:true,audio_path:'synthetic-mixed.wav'});
 assert.equal(await run,null);assert.equal(legacyWrites,0);assert.equal(attached,0);assert.equal(playbacks,0);
 assert.equal(requests[0][1],'origin-character');
});

test('full mixed caller captures exact message and uses the existing guarded shard attachment',async()=>{
 const chat=fs.readFileSync(new URL('../src/lib/stores/chat.svelte.ts',import.meta.url),'utf8');
 const a=chat.indexOf('  captureMixedAudioOwner('),b=chat.indexOf('  private autoSpeakCharacter(',a);
 const js=ts.transpileModule(chat.slice(a,b).trim().replace(/^captureMixedAudioOwner\(/,'function captureMixedAudioOwner('),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 for(const scenario of ['same message','new turn','different chat','different character','replacement','changed variant','changed text','changed audio','mutated audio','streaming','change during CAS','variant persistence wait','variant rejected']){
  const message={id:'same',text:'Original.',current_variant_id:'default',tts_audio:['old.wav'],isStreaming:false};
  const ctx={activeCharacter:{name:'Display'},messages:[message]};
  const shard={character_name:'Stored character',current_chat:'origin'};
  const calls:any[]=[];let release!:(x:boolean)=>void;
  const pending=new Promise<boolean>(r=>{release=r});
  const charactersStore={activeShard:shard,attachLiveMessageAudioIfCurrent:async(...args:any[])=>{calls.push(args);return scenario==='change during CAS'?pending:true}};
  const capture=new Function('charactersStore',js+'\nreturn captureMixedAudioOwner')(charactersStore);
  let releaseVariant!:(x:boolean)=>void;const variantPersistence=new Promise<boolean>(r=>{releaseVariant=r});
  const owner=capture.call(ctx,message,scenario.startsWith('variant ')?variantPersistence:undefined);
  assert.equal(owner.characterName,'Stored character');
  if(scenario==='new turn')ctx.messages.push({...message,id:'new'});
  if(scenario==='different chat')shard.current_chat='other';
  if(scenario==='different character')ctx.activeCharacter={name:'Other'};
  if(scenario==='replacement')ctx.messages=[{...message}];
  if(scenario==='changed variant')message.current_variant_id='regen_0';
  if(scenario==='changed text')message.text='Changed.';
  if(scenario==='changed audio')message.tts_audio=['new.wav'];
  if(scenario==='mutated audio')message.tts_audio.push('new.wav');
  if(scenario==='streaming')message.isStreaming=true;
  const attach=owner.attach('fresh-mixed.wav');
  if(scenario==='change during CAS'){assert.equal(calls.length,1);shard.current_chat='other';release(true);}
  if(scenario.startsWith('variant ')){assert.equal(calls.length,0,'wait for persisted variant');releaseVariant(scenario==='variant persistence wait');}
  const accepted=['same message','new turn','variant persistence wait'].includes(scenario);
  assert.equal(await attach,accepted,scenario);
  assert.equal(calls.length,accepted||scenario==='change during CAS'?1:0,scenario);
  if(accepted){
   assert.deepEqual(calls[0],['Stored character','origin','same','default','Original.',['old.wav'],'fresh-mixed.wav']);
   assert.deepEqual(message.tts_audio,['fresh-mixed.wav']);assert.equal(owner.isCurrent(),true);
  }else{assert.notDeepEqual(message.tts_audio,['fresh-mixed.wav']);}
 }
});

test('full mixed same-message playback persists via owner; ephemeral and single voice keep their flow',async()=>{
 for(const scenario of ['persistent mixed','nonpersistent mixed','ordinary','newer audio during play','rejected attachment','missing owner']){
  let current=true,legacyWrites=0,attached=0,playbacks=0;const requests:any[]=[];
  const speak=method<Function>('  async speakMessage(','  async replayMessage(',{
   ...dual,...stream,filterVoicingText:(s:string)=>s,splitTtsChunks:()=>[],clampVolume:()=>100,
   isTauri:()=>true,ttsSpeak:async(...args:any[])=>{requests.push(args);return {success:true,audio_path:'fresh.wav'}},setMessageExtra:async()=>{legacyWrites++},appLogger:{info(){}},console:{warn(){}}
  });
  const ctx={speakEpoch:0,browserEpoch:0,cancelLiveStream(){},cacheText(){},stopAudio(){},synthesizingMessageId:null,toastBackendError(){},playFile:async()=>{playbacks++;if(scenario==='newer audio during play')current=false;return true}};
  const owner={characterName:'Stored character',isCurrent:()=>current,attach:async()=>{attached++;return scenario!=='rejected attachment'}};
  const options=scenario==='ordinary'?{...opts,speak:{engine:'Custom',voice:'kitty',extra:{}},mixedAudioOwner:owner}:scenario==='nonpersistent mixed'?{...opts,persist:false}:scenario==='missing owner'?opts:{...opts,mixedAudioOwner:owner};
  const result=await speak.call(ctx,'Display','same','She smiles. "Hello!"',options);
  const shouldPlay=!['rejected attachment','missing owner'].includes(scenario);
  assert.equal(playbacks,shouldPlay?1:0,scenario);
  assert.equal(result,shouldPlay&&scenario!=='newer audio during play'?'fresh.wav':null,scenario);
  assert.equal(legacyWrites,scenario==='ordinary'?1:0,scenario);
  assert.equal(attached,['persistent mixed','newer audio during play','rejected attachment'].includes(scenario)?1:0,scenario);
  if(scenario==='missing owner')assert.equal(requests.length,0);
  else {
    assert.equal(requests[0][1],['persistent mixed','newer audio during play','rejected attachment'].includes(scenario)?'Stored character':'Display',scenario);
    assert.equal(requests[0][4],scenario==='ordinary'?undefined:scenario!=='nonpersistent mixed',scenario);
  }
 }
});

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
 assert.match((ctx as any).liveStorageId,/^sow-mix-v1-[0-9a-f]{10}:m1$/);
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
 const ctx={liveMessageId:'m',liveStorageId:'m_mix_123',liveEpoch:3,liveCharName:'Test',liveDual:true,liveDualHalted:'revision',livePlayDone:0,liveSynthDone:1,pcmId:'',liveChunkIndex:1,streamedMessageIds:new Set(['m']),flushLivePending(){},checkSettled(){(this as any).settleLive()},audio:null,speakingMessageId:'m'};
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
 const ctx={liveMessageId:'m',liveStorageId:'m_mix_123',liveEpoch:3,liveCharName:'Test',liveDual:true,liveDualHalted:'revision',livePlayDone:0,liveSynthDone:1,pcmId:'',liveChunkIndex:1,streamedMessageIds:new Set(['m']),flushLivePending(){},checkSettled(){(this as any).settleLive()},audio:null,speakingMessageId:'m'};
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
 const ctx={liveSynthBusy:false,liveEpoch:1,liveMessageId:'m',liveStorageId:'m_mix_1',liveCharName:'Test',liveDual:true,liveDualHalted:false as boolean|string,liveSynthQueue:[{text:'One.',role:'narration'},{text:'Old.',role:'dialogue'}],liveReadyQueue:[],liveChunkIndex:0,liveSynthDone:0,pcmId:'',livePlayBusy:false,synthesizeLiveSegment(){invoked++;return pending},runLivePlay(){played++},checkSettled(){},runLiveSynth:()=>{}};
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
 const fn=method<Function>('  private async runLiveSynth(','  private preloaded:',{settingsStore:{system:{voiceConfig:{native:false}}},appLogger:{warn(){}},ttsDeleteMessageAudio:async(c:unknown,id:unknown)=>{cleaned.push([c,id])}});
 const ctx={liveSynthBusy:false,liveEpoch:1,liveMessageId:'m',liveStorageId:'m_mix_old',liveCharName:'Test',liveDual:true,liveDualHalted:false,liveSynthQueue:[{text:'One.',role:'narration'}],liveChunkIndex:0,synthesizeLiveSegment(){return pending}};
 const run=fn.call(ctx);
 ctx.liveEpoch=2;ctx.liveStorageId='m_mix_new';ctx.liveSynthBusy=true;
 done('old.wav');await run;
 assert.deepEqual(cleaned,[['Test','m_mix_old']]);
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
 const ctx={liveMessageId:'same',liveEpoch:8,liveClosed:false,liveDual:true,liveDualHalted:false,liveDualSource:'B',liveStorageId:'B',liveCharName:'Test',liveSynthQueue:['B'],liveReadyQueue:['B'],streamedMessageIds:new Set(['same']),projectMixedLive:(s:string)=>s,flushLivePending(){flushed++},releasePcm(){stopped++},stopAudio(){stopped++}};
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
 const a=registry.indexOf('export function parseToolCalls('),b=registry.indexOf('export function stripToolCalls(',a);
 assert.ok(a>=0&&b>a);
 const js=ts.transpileModule(registry.slice(a,b).replace('export function','function'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','TOOL_TAG_HEAD_RE',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,/\[TOOL:\s*([A-Za-z0-9_.-]+)\s*/g);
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
 const a=registry.indexOf('export function parseToolCalls('),b=registry.indexOf('export function stripToolCalls(',a);
 const js=ts.transpileModule(registry.slice(a,b).replace('export function','function'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','TOOL_TAG_HEAD_RE',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,/\[TOOL:\s*([A-Za-z0-9_.-]+)\s*/g);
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
 const a=registry.indexOf('export function parseToolCalls('),b=registry.indexOf('export function stripToolCalls(',a);
 const parserJs=ts.transpileModule(registry.slice(a,b).replace('export function','function'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','TOOL_TAG_HEAD_RE',parserJs+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,/\[TOOL:\s*([A-Za-z0-9_.-]+)\s*/g);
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

test('cancelled XML voice tool rounds cannot dispatch further tools or follow-up provider work',async()=>{
 const calling=fs.readFileSync(new URL('../src/lib/stores/calling.svelte.ts',import.meta.url),'utf8');
 const start=calling.indexOf('      let finalSpeech = speech || full;');
 const end=calling.indexOf('        finalSpeech = stripToolCalls(finalSpeech);',start)+'        finalSpeech = stripToolCalls(finalSpeech);'.length;
 const wrapped='async function run(speech:string){'+(calling.slice(start,end)+'\n      }\n      return finalSpeech;').replace("await import('../tools/registry')",'mockRegistry')+'}';
 const js=ts.transpileModule(wrapped,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const xml='<tool_call>{"name":"lookup","arguments":{}}</tool_call>';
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
 const a=registry.indexOf('export function parseToolCalls('),b=registry.indexOf('export function stripToolCalls(',a);
 const js=ts.transpileModule(registry.slice(a,b).replace('export function','function'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','TOOL_TAG_HEAD_RE','ownSpec','externalTools',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,/\[TOOL:\s*([A-Za-z0-9_.-]+)\s*/g,(n:string)=>n==='check',[]);
 const fenced='\x60\x60\x60tool_call\n{"name":"check","arguments":{}}\n\x60\x60\x60';
 const calls=parse('[TOOL:get_system_info] '+fenced+' <tool_call>{"name":"hidden","arguments":{"value":"[TOOL:secret] '+fenced);
 assert.deepEqual(calls.filter((c:any)=>!c.parseError).map((c:any)=>c.name),['check','get_system_info']);
 assert.equal(calls.filter((c:any)=>c.parseError).length,1);
 assert.match(calls.find((c:any)=>c.parseError).parseError,/^XML_BAD_JSON/);
});

test('text fallback adapters omit incomplete XML diagnostics from tool requests',()=>{
 const registry=fs.readFileSync(new URL('../src/lib/tools/registry.ts',import.meta.url),'utf8');
 const a=registry.indexOf('export function parseToolCalls('),b=registry.indexOf('export function stripToolCalls(',a);
 const js=ts.transpileModule(registry.slice(a,b).replace('export function','function'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const parse=new Function('findHiddenXmlClose','TOOL_TAG_HEAD_RE',js+'\nreturn parseToolCalls')(stream.findHiddenXmlClose,/\[TOOL:\s*([A-Za-z0-9_.-]+)\s*/g);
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

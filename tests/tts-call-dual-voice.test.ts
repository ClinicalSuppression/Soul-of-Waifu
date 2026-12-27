import fs from 'node:fs';
import ts from 'typescript';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as dual from '../src/lib/utils/tts-dual-voice.ts';

function compile<T>(src:string, args:Record<string,unknown>, result:string): T {
 const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function(...Object.keys(args),js+'\nreturn '+result)(...Object.values(args));
}
const root=new URL('../src/lib/',import.meta.url);
const registry=fs.readFileSync(new URL('utils/tts-model-registry.ts',root),'utf8');
const compiled=ts.transpileModule(registry,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const exportsObj:Record<string,any>={};
new Function('require','exports',compiled)((name:string)=>{
 assert.equal(name,'./tts-dual-voice');return dual;
},exportsObj);
const calling=fs.readFileSync(new URL('stores/calling.svelte.ts',root),'utf8');
const start=calling.indexOf('  private buildCallTtsOpts(');
const end=calling.indexOf('  private expandCallTtsText(',start);
assert.ok(start>=0 && end>start);
const method=calling.slice(start,end).replace('private buildCallTtsOpts','function buildCallTtsOpts');
const cfg={current_text_to_speech:'Custom',custom_voice:'kitty',custom_narrator_voice:'amelia',custom_dual_voice_enabled:true,custom_base_url:'http://127.0.0.1:8112/v1',custom_model:'neutts-mini-1'};
function opts(char:Record<string,unknown>,mode='Voice Everything') {
 return compile<(char:unknown)=>any>(method,{settingsStore:{system:{ttsVoicingMode:mode}},i18n:{localeTag:'en-US'},buildSpeakParams:exportsObj.buildSpeakParams},'buildCallTtsOpts')(char);
}
test('voice-call options carry the enabled narrator into complete-message playback',()=>{
 const o=opts(cfg);
 assert.equal(o.persist,false);
 assert.equal(o.speak.voice,'kitty');
 assert.equal(o.speak.extra.narrator_voice,'amelia');
 assert.equal(dual.isDualVoice(o.speak.engine,o.speak.extra,o.mode),true);
});
test('voice-call opts preserve legacy single voice and other voicing modes',()=>{
 const o=opts({...cfg,custom_dual_voice_enabled:false});
 assert.equal(o.speak.voice,'kitty');
 assert.equal(o.speak.extra.dual_voice_enabled,undefined);
 const quoteOnly=opts(cfg,'Voice Only Quotes');
 assert.equal(dual.isDualVoice(quoteOnly.speak.engine,quoteOnly.speak.extra,quoteOnly.mode),false);
 assert.equal(dual.dualVoiceForMode(quoteOnly.speak.extra,quoteOnly.mode).narrator_voice,undefined);
});
test('completed call text removes asterisks but retains quotation boundaries',()=>{
 const tts=fs.readFileSync(new URL('stores/tts.svelte.ts',root),'utf8');
 const a=tts.indexOf('export function filterVoicingText('), b=tts.indexOf('function pickVoice(',a);
 assert.ok(a>=0&&b>a);
 const filter=compile<(text:string,mode:string)=>string>(tts.slice(a,b).replace('export function','function'),{stripReasoningForPrompt:(s:string)=>s},'filterVoicingText');
 const source='*She opens the window.* **"Good morning."** *Birds sing.*';
 const o=opts(cfg);
 const clean=filter(dual.sanitizeVoiceMarkup(source),o.mode);
 assert.equal(clean,'She opens the window. "Good morning." Birds sing.');
});
test('a cancelled completed-message call cannot finish the replacement turn',async()=>{
 const a=calling.indexOf('  private speakCurrentResponse('), b=calling.indexOf('  private startLipsyncLoop(',a);
 assert.ok(a>=0 && b>a);
 let resolve!: (entry:null)=>void;
 let finished=0, stopped=0, toasts=0;
 const pending=new Promise<null>(r=>{resolve=r});
 const context={activeCharacter:{name:'Test'},streamingAiText:'Hello',state:'PROCESSING',isSpeakerMuted:false,isAudioPlaying:false,callTtsMessageId:null as string|null,turnEpoch:1,callIsStopped:false,
  onTtsPlaybackFinished(){finished++},startLipsyncLoop(){},stopLipsyncLoop(){stopped++},buildCallTtsOpts(){return opts(cfg)},callStrings:{runtime:{noTtsVoice:'No voice'},toasts:{callTitle:'Call'}}};
 const run=compile<(this:typeof context,text:string)=>void>(calling.slice(a,b).replace('private speakCurrentResponse','function speakCurrentResponse'),{charactersStore:{activeShard:null},hasAssignedTts:()=>true,ttsStore:{speakMessage:()=>pending},sow_toast:()=>{toasts++},setTimeout:()=>0},'speakCurrentResponse');
 run.call(context,'Hello');
 context.turnEpoch++;
 context.callTtsMessageId='replacement';
 resolve(null);
 await pending; await Promise.resolve();
 assert.deepEqual([finished,stopped,toasts],[0,0,0]);
});
test('muting a turn before first audio settles only that owned speaking turn',()=>{
 const a=calling.indexOf('  toggleSpeakerMute(): void'),b=calling.indexOf('  backgroundType',a);
 assert.ok(a>=0 && b>a);
 const run=compile<Function>(calling.slice(a,b).replace('toggleSpeakerMute(): void','function toggleSpeakerMute(): void'),{ttsStore:{stop:async()=>{}},clearTimeout:()=>{}},'toggleSpeakerMute');
 let done=0;
 const ctx={isSpeakerMuted:false,callTtsMessageId:'own',callLiveTtsActive:false,state:'SPEAKING',mouthOpen:0,isAudioPlaying:true,ttsWatchdog:1,onTtsPlaybackFinished(){done++}};
 run.call(ctx);assert.equal(done,1);
 const processing={...ctx,isSpeakerMuted:false,state:'PROCESSING',callTtsMessageId:'own'};run.call(processing);assert.equal(done,1);
});

test('a call muted during generation settles when the same turn completes without live audio',async()=>{
 const a=calling.indexOf('  private async finishCallLiveTts('),b=calling.indexOf('  private speakCurrentResponse(',a);
 assert.ok(a>=0&&b>a);
 const finish=compile<Function>(calling.slice(a,b).replace('private async finishCallLiveTts','async function finishCallLiveTts'),{ttsStore:{finishLiveStream:async()=>{throw new Error('cancelled stream should not finish')}}},'finishCallLiveTts');
 let settled=0;
 const ctx={callLiveTtsActive:false,callTtsMessageId:null,turnEpoch:1,callIsStopped:false,isSpeakerMuted:true,state:'SPEAKING',onTtsPlaybackFinished(){settled++;this.state='LISTENING'}};
 assert.equal(await finish.call(ctx,true),true);
 assert.equal(settled,1);assert.equal(ctx.state,'LISTENING');
 assert.equal(await finish.call(ctx,false),false);
});

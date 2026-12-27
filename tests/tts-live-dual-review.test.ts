import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeMixedSpeech } from '../src/lib/utils/tts-live-dual-voice.ts';
import {planLiveDualVoice,reconcileLiveDualVoice} from '../src/lib/utils/tts-live-dual-voice.ts';
import {livePhrases} from '../src/lib/utils/tts-chunks.ts';
const cases=[
 ['Open. [TOOL: lookup {"city":"SECRET_OSLO","x":[1,2]}] After.','Open. After.'],
 ['Open. <update_state>SECRET_STATE. More</update_state> After.','Open. After.'],
 ['Open. <think>List [1] SECRET_THOUGHT. More</think> After.','Open. After.'],
 ['Open. <tool_call>SECRET_OUTER <tool_call>SECRET_INNER</tool_call> SECRET_TAIL</tool_call> After.','Open. After.'],
 ['Open. [Thinking: SECRET_REASON.] After.','Open. After.'],
 ['Open. '+String.fromCharCode(96).repeat(3)+'SECRET_CODE.'+String.fromCharCode(96).repeat(3)+' After.','Open. After.'],
 ['Open. [TOOL: lookup {"city":"SECRET_UNCLOSED"','Open.'],
 ['Open. <analysis>SECRET_UNCLOSED','Open.'],
 ['Read [One. Two](https://example.invalid/a(b)c) now.','Read One. Two now.'],
 ['Read [ordinary bracket] now.','Read [ordinary bracket] now.'],
] as const;
for(const [raw,expected] of cases) test('stream visibility '+expected+' / '+raw.slice(0,25),()=>{
 let emitted:ReturnType<typeof planLiveDualVoice>=[];
 for(let i=1;i<=raw.length;i++){
  const clean=sanitizeMixedSpeech(raw.slice(0,i),false);
  assert.doesNotMatch(clean,/SECRET_|https:\/\//);
  const result=reconcileLiveDualVoice(emitted,planLiveDualVoice(clean,false,livePhrases));
  assert.equal(result.conflict,false,'prefix '+i);
  emitted.push(...result.ready);
 }
 const clean=sanitizeMixedSpeech(raw,true);
 assert.equal(clean.replace(/\s+/g,' ').trim(),expected);
 assert.doesNotMatch(clean,/SECRET_|https:\/\//);
 assert.equal(reconcileLiveDualVoice(emitted,planLiveDualVoice(clean,true,livePhrases)).conflict,false);
});
test('standalone action mitigation does not break valid emphasis or escaped stars',()=>{
 const raw='"Hi.\n*Really* good." She nods.';
 const expected=[{role:'dialogue',text:'Hi.'},{role:'dialogue',text:'Really good.'},{role:'narration',text:'She nods.'}];
 assert.deepEqual(planLiveDualVoice(raw,true,livePhrases),expected);
 const escaped=planLiveDualVoice('"Hi.\n*Really\\* good." She nods.',true,livePhrases);
 assert.equal(escaped.at(-1)?.role,'narration');
 assert.ok(escaped.every(p=>!p.text.includes('*')));
});
test('alternate reasoning marker families stay hidden at every streamed prefix',()=>{
 const wrapped=['[THINK]SECRET_WORD.[/THINK]','<thought>SECRET_WORD.</thought>','<|START_THINKING|>SECRET_WORD.<|END_THINKING|>','|begin_of_thought|SECRET_WORD.|end_of_thought|','<|think|>SECRET_WORD.</|think|>'];
 for(const privateBlock of wrapped){
   const raw='Open. '+privateBlock+' After.';
   for(let i=1;i<=raw.length;i++)assert.doesNotMatch(sanitizeMixedSpeech(raw.slice(0,i),false),/SECRET_WORD/);
   assert.equal(sanitizeMixedSpeech(raw,true).replace(/\s+/g,' ').trim(),'Open. After.');
 }
});

test('special opener detection does not normalize a whole suffix at each delimiter',()=>{
 const raw='[x] <x> |x '.repeat(1600);
 let scanned=0;
 const lower=String.prototype.toLowerCase;
 String.prototype.toLowerCase=function(){scanned+=String(this).length;return lower.call(this)};
 try{assert.equal(sanitizeMixedSpeech(raw,false),raw);assert.equal(sanitizeMixedSpeech(raw,true),raw)}finally{String.prototype.toLowerCase=lower}
 assert.ok(scanned<raw.length*20,'normalized '+scanned+' characters for '+raw.length+' input');
});

test('a JSON-string XML closer cannot expose tool arguments at any streamed prefix',()=>{
 const raw='<tool_call>{"name":"lookup","arguments":{"value":"literal </tool_call> SECRET_MARKER is hidden. More text."}}</tool_call> Visible.';
 for(let i=1;i<=raw.length;i++){
  const projected=sanitizeMixedSpeech(raw.slice(0,i),false);
  assert.doesNotMatch(projected,/SECRET_MARKER|More text/);
 }
 assert.equal(sanitizeMixedSpeech(raw,true).trim(),'Visible.');
 const escaped='<tool_call>'+JSON.stringify({value:'escaped " literal </tool_call> SECRET_MARKER.'})+'</tool_call> Visible.';
 assert.equal(sanitizeMixedSpeech(escaped,true).trim(),'Visible.');
 const incomplete=raw.slice(0,raw.lastIndexOf('</tool_call>'));
 assert.doesNotMatch(sanitizeMixedSpeech(incomplete,true),/SECRET_MARKER|More text/);
});

test('longer and tilde Markdown blocks keep their entire contents hidden at all prefixes',()=>{
 const backticks=String.fromCharCode(96);
 for(const [open,inner,close] of [[backticks.repeat(4),backticks.repeat(3),backticks.repeat(4)],['~~~~','~~~','~~~~~'],[backticks.repeat(3),'~~~',backticks.repeat(4)]]){
  const raw='Open.\n'+open+'text\nSECRET_FIRST.\n'+inner+'\nSECRET_SECOND.\n'+close+'\nAfter.';
  for(let i=1;i<=raw.length;i++)assert.doesNotMatch(sanitizeMixedSpeech(raw.slice(0,i),false),/SECRET_/u,raw.slice(0,i));
  assert.equal(sanitizeMixedSpeech(raw,true).replace(/\s+/g,' ').trim(),'Open. After.');
 }
});

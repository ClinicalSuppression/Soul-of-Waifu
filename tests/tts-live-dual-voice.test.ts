import assert from 'node:assert/strict';
import test from 'node:test';
import { planLiveDualVoice as plan, reconcileLiveDualVoice, routeLiveVoice } from '../src/lib/utils/tts-live-dual-voice.ts';

import { livePhrases } from '../src/lib/utils/tts-chunks.ts';
const planLiveDualVoice=(text:string, final:boolean)=>plan(text,final,livePhrases);

const n=(text:string)=>({role:'narration',text});
const d=(text:string)=>({role:'dialogue',text});

test('emits narrator and dialogue before closing quote or final response',()=>{
 const a=planLiveDualVoice('*She waits.* "First sentence. Next',false);
 assert.deepEqual(a,[n('She waits.'),d('First sentence.')]);
 const b=planLiveDualVoice('*She waits.* "First sentence. Next sentence." She smiles. More',false);
 assert.deepEqual(b,[n('She waits.'),d('First sentence.'),d('Next sentence.'),n('She smiles.')]);
 assert.deepEqual(reconcileLiveDualVoice(a,b),{conflict:false,ready:b.slice(a.length)});
});
test('final and split tokens preserve quote state, apostrophes, and formatting',()=>{
 assert.deepEqual(planLiveDualVoice("She can't wait. 'Don't go.' Then \u201cHello. Bye.\u201d.",true),[n("She can't wait."),d("Don't go."),n('Then'),d('Hello.'),d('Bye.')]);
 assert.deepEqual(planLiveDualVoice('She walks. "Hello. Another',false),[n('She walks.'),d('Hello.')]);
 assert.deepEqual(planLiveDualVoice('**"Hello!"** *She smiles.*',true),[d('Hello!'),n('She smiles.')]);
});
test('new-line paired action recovers narration after malformed quote; open partial action waits',()=>{
 const first='She waves. "Hello.\n*She turns';
 assert.deepEqual(planLiveDualVoice(first,false),[n('She waves.'),d('Hello.')]);
 const second=first+' away.*\n"Goodbye."';
 assert.deepEqual(planLiveDualVoice(second,true),[n('She waves.'),d('Hello.'),n('She turns away.'),d('Goodbye.')]);
 assert.deepEqual(planLiveDualVoice('"He said **yes**. Still talking.',true),[d('He said yes.'),d('Still talking.')]);
});
test('unclosed dialogue remains dialogue until response end, next response starts narration',()=>{
 assert.deepEqual(planLiveDualVoice('"One sentence. Another.',true),[d('One sentence.'),d('Another.')]);
 assert.deepEqual(planLiveDualVoice('A fresh response.',true),[n('A fresh response.')]);
});
test('number measurements and escaped double quotes do not change role',()=>{
 assert.deepEqual(planLiveDualVoice('A 6" mark. He wrote \\"quote\\". "Yes."',true),[n('A 6" mark.'),n('He wrote \\"quote\\".'),d('Yes.')]);
});
test('a conflicting rewrite never replays already emitted audio',()=>{
 assert.deepEqual(reconcileLiveDualVoice([n('A.')],[n('B.'),d('Hi.')]),{conflict:true,ready:[]});
});
test('long open dialogue is chunked without waiting for its closing delimiter',()=>{
 const raw='"'+ 'A long line of words '.repeat(24)+'rest';
 const pieces=planLiveDualVoice(raw,false);
 assert.ok(pieces.length>=2);
 assert.ok(pieces.every(p=>p.role==='dialogue'&&p.text.length<=160));
});
test('per-role API requests carry explicit voice and strip routing keys',()=>{
 const extra={dual_voice_enabled:true,narrator_voice:'amelia',model:'neutts-mini-1',base_url:'http://127.0.0.1:8112/v1',speed:1};
 assert.deepEqual(routeLiveVoice('kitty',extra,'narration'),{voice:'amelia',extra:{model:'neutts-mini-1',base_url:'http://127.0.0.1:8112/v1',speed:1}});
 assert.equal(routeLiveVoice('kitty',extra,'dialogue').voice,'kitty');
 assert.throws(()=>routeLiveVoice('',extra,'dialogue'));
 assert.throws(()=>routeLiveVoice('kitty',{...extra,narrator_voice:'kitty'},'narration'));
});
import { dualVoiceFormattingBlocks } from '../src/lib/utils/tts-live-dual-voice.ts';
test('formatting guidance is opt-in only and does not edit existing prompt content',()=>{
 const cfg={current_text_to_speech:'Custom',custom_dual_voice_enabled:true};
 const original=Object.freeze({ ...cfg });
 const blocks=dualVoiceFormattingBlocks(original,'Voice Everything');
 assert.equal(blocks.length,1);
 assert.match(blocks[0],/close every dialogue quotation/i);
 assert.deepEqual(dualVoiceFormattingBlocks({...cfg,custom_dual_voice_enabled:false},'Voice Everything'),[]);
 assert.deepEqual(dualVoiceFormattingBlocks(cfg,'Voice Only Quotes'),[]);
 assert.deepEqual(dualVoiceFormattingBlocks({...cfg,current_text_to_speech:'Piper'},'Voice Everything'),[]);
 assert.deepEqual(original,cfg);
});
test('streaming voice validation retains native narrator limits',()=>{
 const base={dual_voice_enabled:true,narrator_voice:'amelia'};
 assert.throws(()=>routeLiveVoice('kitty',{...base,narrator_voice:'x'.repeat(257)},'narration'));
 assert.throws(()=>routeLiveVoice('kitty',{...base,narrator_voice:'a\u0001b'},'narration'));
 assert.throws(()=>routeLiveVoice('kitty',{...base,rvc_enabled:true},'dialogue'));
});

test('append-only trailing punctuation and closers never revise emitted speech',()=>{
 for(const raw of ['((Yes.)) Next.','[[Yes!]] Next.','"((Yes?!)) More." Then.']){
  const emitted:ReturnType<typeof planLiveDualVoice>=[];
  for(let i=1;i<=raw.length;i++){
   const update=reconcileLiveDualVoice(emitted,planLiveDualVoice(raw.slice(0,i),false));
   assert.equal(update.conflict,false,raw.slice(0,i));emitted.push(...update.ready);
  }
  assert.equal(reconcileLiveDualVoice(emitted,planLiveDualVoice(raw,true)).conflict,false);
 }
 assert.deepEqual(planLiveDualVoice('((Yes.)) Next',false),[n('((Yes.))')]);
});

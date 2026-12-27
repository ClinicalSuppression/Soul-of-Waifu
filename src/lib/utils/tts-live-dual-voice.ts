import type { livePhrases } from './tts-chunks';

export type LiveVoiceRole = 'narration' | 'dialogue';
export interface LiveVoiceSegment { role: LiveVoiceRole; text: string }
export const LIVE_DUAL_VOICE_MAX_CHARS = 54_000;
const MAX_ACTION_LOOKAHEAD = 512;
const word = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
const apostrophe = (c: string) => c === "'" || c === '\u2018' || c === '\u2019';
const closing: Record<string,string> = { '"':'"', "'":"'", '\u201c':'\u201d', '\u2018':'\u2019', '\u00ab':'\u00bb' };

/** Plan only stable, ready phrases from cumulative streamed text. A role
 * boundary flushes that role; within it ordinary live phrase splitting
 * preserves low latency, even while dialogue is still open. An incomplete
 * quote is intentionally dialogue in live mode, unlike whole-message parsing.
 */
export function planLiveDualVoice(raw: string, final: boolean, phrases: typeof livePhrases): LiveVoiceSegment[] {
  const chars = [...raw.slice(0,LIVE_DUAL_VOICE_MAX_CHARS)];
  const out: LiveVoiceSegment[] = [];
  let quote = '', span = '', escaped = false, lineStart = true;
  const emit = (finished: boolean) => {
    const stable = finished ? span : span.replace(/[.!?\u2026;:\n]+[)\]]*$/u, '');
    for (const text of phrases(stable, finished).ready) {
      if (/[\p{L}\p{N}]/u.test(text)) out.push({role:quote ? 'dialogue':'narration',text});
    }
    span = '';
  };
  // Keep an ambiguous terminal delimiter until the next token. Ordinary
  // letters stay visible to the phrase splitter so decimals/abbreviations
  // and ellipses cannot change a previously emitted punctuation cluster.
  const last=chars[chars.length-1] || '';
  const end = !final && (last in closing || apostrophe(last) || last==='\u201d' || last==='\u00bb' || last==='*' || last==='\\' || /[\uD800-\uDBFF]/u.test(last)) ? Math.max(0,chars.length-1) : chars.length;
  for (let i=0;i<end;i++) {
    const c=chars[i], prev=chars[i-1], next=chars[i+1];
    const wasEscaped=escaped;
    escaped=c==='\\' ? !escaped : false;
    if (c==='*') {
      if(wasEscaped) { if(span.endsWith('\\')) span=span.slice(0,-1); lineStart=false; continue; }
      // A paired, single-asterisk action at start of line is the sole
      // recovery cue. Bold emphasis and inline stars do not reset a quote.
      if (quote && lineStart && prev!=='*' && next!=='*') {
        let a=i+1, odd=false;
        for(;a<chars.length && a-i<=MAX_ACTION_LOOKAHEAD && chars[a]!=='\n';a++){
          if(chars[a]==='*' && !odd) break;
          odd=chars[a]==='\\' ? !odd : false;
        }
        const paired=chars[a]==='*' && !odd && chars[a+1]!=='*' && a>i+1;
        let after=a+1;
        if(paired) while(after<chars.length && /[ \t\r]/u.test(chars[after])) after++;
        if (paired && (chars[after]==='\n' || (final && after>=chars.length) ||
          (after>a+1 && after+1<chars.length && !!closing[chars[after]] && word(chars[after+1])))) { emit(true); quote=''; }
        else if (!final && ((a===chars.length && a-i<=MAX_ACTION_LOOKAHEAD) ||
          (paired && (after>=chars.length || (after===chars.length-1 && !!closing[chars[after]])) && after-i<=MAX_ACTION_LOOKAHEAD))) { emit(true); break; }
      }
      // Asterisk formatting is never forwarded to TTS.
      lineStart=false;
      continue;
    }
    if (!wasEscaped) {
      if (quote && c===quote && !(apostrophe(c)&&word(next))) {
        emit(true); quote=''; lineStart=false; continue;
      }
      const close=closing[c];
      if (!quote && close && !(apostrophe(c)&&word(prev)) &&
          !(c==='"' && !!prev && /\p{N}/u.test(prev))) {
        emit(true); quote=close; lineStart=false; continue;
      }
    }
    span+=c;
    if(c==='\n') lineStart=true;
    else if(!/\s/u.test(c)) lineStart=false;
  }
  emit(final);
  return out;
}

/** Match live asterisk cleanup without consuming escapes on actual quotes. */
export function stripMixedFormattingStars(text:string):string {
  let out='',escaped=false;
  for(const c of text){
    if(c==='*'){
      if(escaped)out=out.slice(0,-1);
      escaped=false;continue;
    }
    out+=c;escaped=c==='\\'?!escaped:false;
  }
  return out;
}

/** Cumulative provider revisions after emission cannot unspeak audio.
 * Stop enqueueing on a conflicting prefix rather than replaying it or
 * changing the voice of already accepted chunks.
 */
export function reconcileLiveDualVoice(emitted: readonly LiveVoiceSegment[], planned: readonly LiveVoiceSegment[]): {conflict:boolean;ready:LiveVoiceSegment[]} {
  if (emitted.length>planned.length || emitted.some((p,i)=>p.role!==planned[i]?.role || p.text!==planned[i]?.text)) return {conflict:true,ready:[]};
  return {conflict:false,ready:planned.slice(emitted.length)};
}

/** Roles already classified by the streaming planner must not be
 * reparsed as a complete message. Never silently default a missing ID.
 */
export function routeLiveVoice(dialogue: string, extra:Record<string,unknown>, role:LiveVoiceRole): {voice:string;extra:Record<string,unknown>} {
  const {dual_voice_enabled: _dual, narrator_voice: narratorRaw, ...rest}=extra;
  const narrator=typeof narratorRaw==='string'?narratorRaw.trim():'';
  const primary=dialogue.trim();
  if(!primary || !narrator || primary===narrator || [...narrator].length>256 || /[\p{Cc}]/u.test(narrator) || rest.rvc_enabled===true) throw new Error('Separate narrator voice requires two distinct voice IDs and RVC disabled.');
  return {voice:role==='dialogue'?primary:narrator,extra:rest};
}

/** Small runtime prompt addition; never changes stored persona instructions. */
export function dualVoiceFormattingBlocks(config: {current_text_to_speech?:unknown;custom_dual_voice_enabled?:unknown}, mode: string): string[] {
  if (config.current_text_to_speech !== 'Custom' || config.custom_dual_voice_enabled !== true || mode !== 'Voice Everything') return [];
  return ['For speech playback, close every dialogue quotation. Keep descriptions outside quotations; if marking actions, put each complete *action* on its own line. Do not use decorative asterisks around dialogue.'];
}
const HIDDEN_TAGS = new Set(['think','thinking','reasoning','analysis','scratchpad','scratch_pad','scratch-pad','thought','thoughts','reason','reflect','reflection','monologue','inner_monologue','inner-monologue','chain_of_thought','chain-of-thought','cot','longcat_think','state_update','update_state','state-update','update-state','tool_call','function_call','tool_result','scenario_proposal']);
const tagFamily=(tag:string)=>['state_update','update_state','state-update','update-state'].includes(tag)?'state_update':tag;

const JSON_HIDDEN_TAGS=new Set(['tool_call','function_call','tool_result','state_update','scenario_proposal']);
/** Structural XML end, respecting nested hidden tags and escaped JSON strings. */
export function findHiddenXmlClose(text:string, contentStart:number, opener:string):{start:number;end:number}|null {
  const stack=[tagFamily(opener.toLowerCase())];
  const tags=/<\s*(\/?)\s*([a-z_-]+)(?=[\s/>])[^>]*>/iy;
  let quoted=false,escaped=false;
  for(let i=contentStart;i<text.length;i++){
    const c=text[i];
    if(JSON_HIDDEN_TAGS.has(stack[stack.length-1])){
      if(quoted){
        if(escaped){escaped=false;continue;}
        if(c==='\\'){escaped=true;continue;}
        if(c==='"')quoted=false;
        continue;
      }
      if(c==='"'){quoted=true;continue;}
    }
    if(c!=='<')continue;
    tags.lastIndex=i;const match=tags.exec(text);
    if(!match)continue;
    const name=match[2].toLowerCase();
    if(!HIDDEN_TAGS.has(name))continue;
    const family=tagFamily(name);
    if(match[1]){
      if(stack[stack.length-1]===family)stack.pop();
      if(!stack.length)return {start:i,end:tags.lastIndex};
    } else if(!/\/\s*>$/.test(match[0]))stack.push(family);
    i=tags.lastIndex-1;
  }
  return null;
}

export function stripToolXmlBlocks(text:string):string {
  const opens=/<tool_call\s*>/gi;
  let out='',cursor=0,match:RegExpExecArray|null;
  while((match=opens.exec(text))){
    out+=text.slice(cursor,match.index);
    const close=findHiddenXmlClose(text,opens.lastIndex,'tool_call');
    if(!close)return out;
    cursor=close.end;
    opens.lastIndex=cursor;
  }
  return out+text.slice(cursor);
}

/** Find a balanced bracket/parenthesis boundary with escapes; JSON tool
 * arguments use double-quoted strings, while Markdown labels do not. */
function balancedClose(text:string, start:number, open:string, close:string, json=false):number {
  let depth=0, quoted=false, escaped=false;
  for(let i=start;i<text.length;i++){
    const c=text[i];
    if(escaped){escaped=false;continue;}
    if(c==='\\'){escaped=true;continue;}
    if(json && c==='"'){quoted=!quoted;continue;}
    if(quoted) continue;
    if(c===open) depth++;
    if(c===close && --depth===0) return i;
  }
  return -1;
}

const SPECIAL_OPENERS=['[think]','|begin_of_thought|','<|start_thinking|>','<|think|>','<|thinking|>','<|thought|>','<|reasoning|>','<|channel|>analysis','<|channel|>thought'];
// Examine only a viable opener prefix. Stop on the first mismatch instead of
// lowercasing every remaining suffix in delimiter-heavy cumulative responses.
function partialSpecialOpener(text:string,start:number):boolean {
  let prefix='';
  for(let i=start;i<text.length;i++){
    const c=text[i];
    if(/\s/u.test(c))continue;
    prefix+=c.toLowerCase();
    if(!SPECIAL_OPENERS.some(mark=>mark.startsWith(prefix)))return false;
  }
  return true;
}

/** Stable, fail-closed visible-text projection for mixed speech. Never emit
 * a potential hidden opener or unresolved link before its meaning is known.
 * At EOF unclosed hidden content is discarded, not spoken. */
export function sanitizeMixedSpeech(text:string, final:boolean, depth=0):string {
  if(depth>8) return '';
  let out='', i=0;
  const special = [
      [/^\[think\]/i,/\[\/think\]/ig],
      [/^\|begin_of_thought\|/i,/\|end_of_thought\|/ig],
      [/^<\|\s*start_thinking\s*\|>/i,/<\|\s*end_thinking\s*\|>/ig],
      [/^<\|(?:think|thinking|thought|reasoning)\|>/i,/<\/\|(?:think|thinking|thought|reasoning)\|>/ig],
      [/^<\|\s*channel\s*\|>\s*(?:analysis|thought)\b/i,/<\|(?:end|return|call)\|>|<\|\s*channel\s*\|>\s*final\b/ig],
    ] as const;
  while(i<text.length){
    let specialHandled=false;
    if ('[<|'.includes(text[i])) {
      for(const [open,close] of special){
        const matched=text.slice(i).match(open);
        if(!matched)continue;
        close.lastIndex=i+matched[0].length;
        const ended=close.exec(text);
        if(!ended)return out;
        out+=' ';i=close.lastIndex;specialHandled=true;break;
      }
      if(specialHandled)continue;
      if(!final && partialSpecialOpener(text,i))break;
    }
    if(text[i]==='`' || text[i]==='~'){
      const marker=text[i];
      let lineStart=i;
      while(lineStart>0&&i-lineStart<3&&/[ \t]/.test(text[lineStart-1]))lineStart--;
      const atLineStart=lineStart===0||text[lineStart-1]==='\n';
      let openingEnd=i+1;
      while(text[openingEnd]===marker)openingEnd++;
      const length=openingEnd-i;
      if(length>=3 && (marker==='`'||atLineStart)){
        const newline=atLineStart?text.indexOf('\n',openingEnd):-1;
        const blockFence=atLineStart&&(marker==='~'||!text.slice(openingEnd,newline<0?text.length:newline).includes('`'));
        if(blockFence){
          if(newline<0)break;
          const closing=new RegExp('^[ \\t]{0,3}'+marker+'{'+length+',}[ \\t]*\\r?$','gm');
          closing.lastIndex=newline+1;
          const close=closing.exec(text);
          if(!close||(!final&&closing.lastIndex===text.length))break;
          out+=' ';i=closing.lastIndex;continue;
        }
        // Preserve the pre-existing inline triple-delimiter syntax while
        // matching the full run instead of a shorter delimiter inside it.
        const runs=/`+/g;runs.lastIndex=openingEnd;
        let close:RegExpExecArray|null;
        do{close=runs.exec(text)}while(close&&close[0].length!==length);
        if(!close)break;
        out+=' ';i=runs.lastIndex;continue;
      }
      if(!final && openingEnd===text.length && (marker==='`'||atLineStart))break;
      out+=text.slice(i,openingEnd);i=openingEnd;continue;
    }
    if(text[i]==='<'){
      const rest=text.slice(i);
      const head=rest.match(/^<\s*(\/?)\s*([a-z_-]+)(?=[\s/>])/i);
      const partial=rest.match(/^<\s*\/?\s*([a-z_-]*)$/i);
      if(partial && [...HIDDEN_TAGS].some(t=>t.startsWith(partial[1].toLowerCase()))) break;
      if(head && HIDDEN_TAGS.has(head[2].toLowerCase())){
        const firstEnd=text.indexOf('>',i+head[0].length);
        if(firstEnd<0) break;
        if(head[1] || /\/\s*>$/.test(text.slice(i,firstEnd+1))){out+=' ';i=firstEnd+1;continue;}
        const close=findHiddenXmlClose(text,firstEnd+1,head[2]);
        if(!close)break;
        out+=' ';i=close.end;continue;
      }
    }
    if(text[i]==='['){
      const rest=text.slice(i);
      const hidden=/^\[\s*(?:tool|thinking)\s*:/i.test(rest);
      const possible=/^\[\s*(?:t|to|too|tool|th|thi|thin|think|thinki|thinkin|thinking)\s*$/i.test(rest);
      if(possible)break;
      const close=balancedClose(text,i,'[',']',hidden);
      if(hidden){
        if(close<0)break;
        out+=' ';i=close+1;continue;
      }
      if(close<0){
        if(final)out+='['+sanitizeMixedSpeech(text.slice(i+1),true,depth+1);
        break;
      }
      if(close+1===text.length && !final) break;
      const label=sanitizeMixedSpeech(text.slice(i+1,close),true,depth+1);
      if(text[close+1]==='('){
        const dest=balancedClose(text,close+1,'(',')');
        if(dest<0){if(final)out+=label;break;}
        out+=label;i=dest+1;continue;
      }
      out+='['+label+']';i=close+1;continue;
    }
    out+=text[i++];
  }
  return out;
}

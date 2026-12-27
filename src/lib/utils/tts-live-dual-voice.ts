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
    const stable = finished ? span : span.replace(/[.!?\u2026;:\n]+$/u, '');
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
    if (c==='*' && !wasEscaped) {
      // A paired, single-asterisk action at start of line is the sole
      // recovery cue. Bold emphasis and inline stars do not reset a quote.
      if (quote && lineStart && prev!=='*' && next!=='*') {
        let a=i+1;
        while(a<chars.length && a-i<=MAX_ACTION_LOOKAHEAD && chars[a]!=='\n' && chars[a]!=='*') a++;
        const paired=chars[a]==='*' && chars[a+1]!=='*' && a>i+1;
        if (paired && (final || a+1<chars.length)) { emit(true); quote=''; }
        else if (!final && a===chars.length && a-i<=MAX_ACTION_LOOKAHEAD) { emit(true); break; }
        else if (!final && paired && a===chars.length-1) { emit(true); break; }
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

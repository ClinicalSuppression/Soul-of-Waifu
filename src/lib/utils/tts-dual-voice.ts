/** Private, opt-in text-chat dialogue/narrator routing. */
export interface CustomDualVoiceConfig {
  custom_dual_voice_enabled?: unknown;
  custom_narrator_voice?: unknown;
  custom_voice?: unknown;
  rvc_enabled?: unknown;
  rvc_file?: unknown;
}
export type DualVoiceIssue = 'invalid_voice' | 'rvc';
export function dualVoiceValidation(config:CustomDualVoiceConfig): DualVoiceIssue | null {
  if (config.custom_dual_voice_enabled !== true) return null;
  const primary = typeof config.custom_voice === 'string' ? config.custom_voice.trim() : '';
  const narrator = typeof config.custom_narrator_voice === 'string' ? config.custom_narrator_voice.trim() : '';
  if (!primary || !narrator || primary === narrator || [...narrator].length > 256 || /[\x00-\x1f\x7f]/.test(narrator)) return 'invalid_voice';
  if (config.rvc_enabled === true && typeof config.rvc_file === 'string' && config.rvc_file.trim()) return 'rvc';
  return null;
}
/** Keep the opt-in explicit; a malformed imported config must fail clearly at synthesis. */
export function customDualVoiceExtra(config: CustomDualVoiceConfig, allow: boolean): Record<string, unknown> {
  if (!allow || config.custom_dual_voice_enabled !== true) return {};
  return {
    dual_voice_enabled: true,
    narrator_voice: typeof config.custom_narrator_voice === 'string' ? config.custom_narrator_voice.trim() : '',
  };
}
export function dualVoiceForMode(extra: Record<string, unknown>, mode: string): Record<string, unknown> {
  if (mode === 'Voice Everything') return extra;
  const { dual_voice_enabled: _enabled, narrator_voice: _narrator, ...rest } = extra;
  return rest;
}

/** Older cards omit the fields; false and absent mean the same cache policy. */
export function dualVoiceCacheChanged(before: CustomDualVoiceConfig, after: CustomDualVoiceConfig): boolean {
  const oldEnabled = before.custom_dual_voice_enabled === true;
  const newEnabled = after.custom_dual_voice_enabled === true;
  if (oldEnabled !== newEnabled) return true;
  if (!newEnabled) return false;
  const voice = (config: CustomDualVoiceConfig) => typeof config.custom_narrator_voice === 'string' ? config.custom_narrator_voice.trim() : '';
  return voice(before) !== voice(after);
}


/** Use the same exclusions for streamed and complete-message speech. */
export function sanitizeVoiceMarkup(text: string): string {
  return text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, ' ')
    .replace(/<(tool_call|function_call|tool_result|scenario_proposal)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, ' ')
    .replace(/\[([^\]]+)\]\([^)]*(?:\)|$)/g, '$1');
}

export function isDualVoice(engine: string, extra: Record<string, unknown>, mode: string): boolean {
  return engine === 'Custom' && mode === 'Voice Everything' && extra.dual_voice_enabled === true;
}

/** An opted-in profile must specify its actual dialogue voice, including when invalid. */
export function customDialogueVoice(config: CustomDualVoiceConfig, allow: boolean): string {
  const voice = typeof config.custom_voice === 'string' ? config.custom_voice.trim() : '';
  return allow && config.custom_dual_voice_enabled === true ? voice : voice || 'alloy';
}

export function voiceForSpeechRequest(engine: string, voice: string | undefined, voiceType: string | undefined, dual: boolean): string {
  if (engine === 'Custom' && dual) return voice ?? '';
  return voice || voiceType || '';
}

export function permitsBrowserFallback(engine: string, extra: Record<string, unknown>, dual: boolean): boolean {
  return !dual && !extra.rvc_strict && !['Piper','Supertonic','Kokoro','Pocket TTS','Fish Audio'].includes(engine);
}


/** Only legacy single-voice requests may be truncated before backend chunking.
 * Mixed requests need their complete closing delimiters for role assignment;
 * the native planner enforces the same bounded number of synthesis chunks.
 */
export function prepareBoundedVoiceText(text:string, dual:boolean, capChars:number, capLimit:number,
    split: (text:string, limit:number)=>string[]): {text:string;truncated:boolean} {
  if (dual || [...text].length <= capChars) return {text,truncated:false};
  let acc = '';
  for (const part of split(text, capLimit)) {
    if ([...acc].length + [...part].length + 1 > capChars) break;
    acc = acc ? acc + ' ' + part : part;
  }
  return {text:acc || [...text].slice(0,capChars).join(''),truncated:true};
}

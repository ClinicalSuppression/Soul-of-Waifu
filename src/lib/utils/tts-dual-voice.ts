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

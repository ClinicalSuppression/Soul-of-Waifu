export const ttsRuntimeRu = {
  mixedStreamStopped: (reason: string) => reason === 'revision' ? 'Ответ был изменён; оставшаяся озвучка остановлена.' : reason === 'limit' ? 'Достигнут лимит озвучки.' : 'Не удалось озвучить ответ двумя голосами.',
  voiceTitle: 'Озвучка',
  backendFailedNoFallback: (error: string) => `Не удалось синтезировать речь (${error}). Воспроизведение остановлено.`,
  backendFailed: (error: string) =>
    `Озвучка движком не удалась (${error}) — звучит системный голос.`,
};

export const ttsRuntimeEn = {
  mixedStreamStopped: (reason: string) => reason === 'revision' ? 'The reply changed after speech began; remaining audio stopped to avoid repeating words.' : reason === 'limit' ? 'Mixed voice streaming reached its safety limit.' : 'Mixed voice engine failed; remaining audio stopped.',
  voiceTitle: 'Voice',
  backendFailedNoFallback: (error: string) => `Engine voice failed (${error}) - playback stopped.`,
  backendFailed: (error: string) =>
    `Engine voice failed (${error}) — falling back to the system voice.`,
};

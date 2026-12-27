use std::path::PathBuf;
use crate::models::{RvcModelInfo, RvcParams, TtsSpeakResult};
use crate::services::path_resolver::PathResolver;
pub const CANONICAL_TTS_ENGINES: &[&str] = &[
    "Edge-TTS",
    "Supertonic",
    "Pocket TTS",
    "Fish Audio",
    "Kokoro",
    "Piper",
    "Custom",
    "AllTalk-Server",
    "Nothing",
];
pub const CANONICAL_STT_HALLUCINATIONS: &[&str] = &[
    "субтитры создавал", "редактор субтитров", "спасибо за просмотр",
    "подписывайтесь на канал", "продолжение следует", "субтитры",
    "а. семенов", "перевод", "озвучка", "Thank you.",
    "ВЕСЕЛАЯ МУЗЫКА", "СПОКОЙНАЯ МУЗЫКА", "ГРУСТНАЯ МЕЛОДИЯ",
    "ЛИРИЧЕСКАЯ МУЗЫКА", "ДИНАМИЧНАЯ МУЗЫКА", "ТАИНСТВЕННАЯ МУЗЫКА",
    "ТОРЖЕСТВЕННАЯ МУЗЫКА", "ИНТРИГУЮЩАЯ МУЗЫКА", "НАПРЯЖЕННАЯ МУЗЫКА",
    "ПЕЧАЛЬНАЯ МУЗЫКА", "ТРЕВОЖНАЯ МУЗЫКА", "МУЗЫКАЛЬНАЯ ЗАСТАВКА",
    "ПЕРЕСТРЕЛКА", "ГУДОК ПОЕЗДА", "РЁВ МОТОРА", "ШУМ ДВИГАТЕЛЯ",
    "СИГНАЛ АВТОМОБИЛЯ", "ЛАЙ СОБАК", "ПЕС ЛАЕТ", "КАШЕЛЬ", "ВЫСТРЕЛЫ",
    "ШУМ ДОЖДЯ", "ПЕСНЯ", "ПО ГРОМКОГОВОРИЧЕСКОМУ ЯЗЫКЕ", "ПО ГРОМКОГОВОРИТЕЛЮ",
    "ВЗРЫВ", "ШУМ МОТОРА", "ПЛЕСК ВОДЫ", "ГУДОК АВТОМОБИЛЯ", "ЛАЙ СОБАКИ",
    "ПО ТВ.", "АПЛОДИСМЕНТЫ", "ГОРОДСКОЙ ШУМ", "ПОЛИЦИЯ", "ГОРОДСКОЙ ГУДОК",
    "СИГНАЛ МАШИНЫ", "СМЕХ", "СТУК В ДВЕРЬ", "АААААААААААААААААА",
    "ПОЛИЦЕЙСКАЯ СИРЕНА", "ЗВОНОК В ДВЕРЬ", "Спасибо за субтитры!",
    "Субтитры добавил DimaTorzok", "Субтитры подогнал «Симон»!",
    "Редактор субтитров М.Лосева Корректор А.Егорова",
    "Редактор субтитров А.Синецкая Корректор А.Егорова",
    "Редактор субтитров Т.Горелова Корректор А.Егорова",
    "Редактор субтитров Е.Жукова Корректор А.Егорова",
    "Редактор субтитров А.Семкин Корректор А.Егорова",
    "Редактор субтитров А.Захарова Корректор А.Егорова",
    "Смотрите продолжение во второй части видео.",
    "Смотрите продолжение в следующей части.",
    "Смотрите продолжение в следующей части видео.",
    "Смотрите продолжение в 4 части видео.",
    "Смотрите продолжение в следующей серии...",
    "Смотрите продолжение во второй части.", "Продолжение следует...",
    "ПОДПИШИСЬ НА КАНАЛ", "ПОДПИШИСЬ!", "ПОДПИШИСЬ",
    "🦜", "💥", "😎", "🤨", "🤔", "Поехали!", "Поехали.", "Девушки отдыхают..."
];
pub struct TtsSttService;
impl TtsSttService {
    pub fn is_canonical_engine(engine: &str) -> bool {
        let t = engine.trim();
        if t.eq_ignore_ascii_case("Edge TTS") {
            return true;
        }
        CANONICAL_TTS_ENGINES.iter().any(|e| e.eq_ignore_ascii_case(t))
    }
    pub fn normalize_engine(engine: &str) -> String {
        let t = engine.trim();
        if t.eq_ignore_ascii_case("Edge TTS") {
            return "Edge-TTS".to_string();
        }
        if t.eq_ignore_ascii_case("None") {
            return "Nothing".to_string();
        }
        if t.eq_ignore_ascii_case("ElevenLabs") {
            return "Edge-TTS".to_string();
        }
        if let Some(canonical) = CANONICAL_TTS_ENGINES.iter().find(|e| e.eq_ignore_ascii_case(t)) {
            return canonical.to_string();
        }
        t.to_string()
    }
    pub fn clamp_rvc_params(f0up_key: i32, index_rate: f32, protect: f32) -> RvcParams {
        RvcParams {
            f0up_key: f0up_key.clamp(-12, 12),
            index_rate: index_rate.clamp(0.0, 1.0),
            protect: protect.clamp(0.0, 0.5),
        }
    }
    pub fn is_hallucination(text: &str) -> bool {
        let clean = text.trim();
        if !clean.chars().any(|c| c.is_alphanumeric()) {
            return true;
        }
        let lower = clean.trim_end_matches(['.', '!', '?']).to_lowercase();
        CANONICAL_STT_HALLUCINATIONS.iter().any(|h| lower == h.trim_end_matches(['.', '!', '?']).to_lowercase())
    }
    pub fn list_rvc_models() -> Vec<RvcModelInfo> {
        crate::services::voice::conversion::catalog()
    }
    pub fn resolve_character_audio_dir(char_name: &str) -> PathBuf {
        let safe_char = PathResolver::sanitize_file_component(char_name);
        PathResolver::resolve_write(&format!("app/data/tts_audio/{}", safe_char))
    }

    pub fn resolve_message_audio_path(char_name: &str, message_id: &str) -> PathBuf {
        let safe_mid = Self::sanitize_message_id(message_id);
        Self::resolve_character_audio_dir(char_name).join(format!("{}.wav", safe_mid))
    }
    // The frontend sends the full logical ID and an opaque generation token.
    // Hashing the logical ID here keeps names bounded without losing the
    // association needed by edits or allowing stale cleanup to remove siblings.
    fn mixed_message_prefix(logical_id: &str) -> String {
        use sha2::{Digest, Sha256};
        let hash = format!("{:x}", Sha256::digest(logical_id.as_bytes()));
        format!("sow_mix_v1_{}_", &hash[..32])
    }
    fn mixed_storage_stem(storage_id: &str) -> Option<String> {
        let (generation, logical_id) = storage_id.strip_prefix("sow-mix-v1-")?.split_once(':')?;
        if generation.len() != 10 || !generation.bytes().all(|b| b.is_ascii_hexdigit()) || logical_id.is_empty() {
            return None;
        }
        Some(format!("{}{}", Self::mixed_message_prefix(logical_id), generation.to_ascii_lowercase()))
    }
    pub fn matches_message_audio_file(message_id: &str, filename: &str) -> bool {
        let Some(stem) = filename.strip_suffix(".wav") else { return false; };
        if let Some(generation) = Self::mixed_storage_stem(message_id) {
            return stem == generation || stem.strip_prefix(&generation).is_some_and(|suffix| suffix.starts_with("_s"));
        }
        // Retain existing single-voice filename deletion, plus all generations
        // of this exact logical message, including imported long IDs.
        stem.starts_with(&Self::sanitize_message_id(message_id)) ||
            stem.starts_with(&Self::mixed_message_prefix(message_id))
    }
    fn sanitize_message_id(mid: &str) -> String {
        if let Some(stem) = Self::mixed_storage_stem(mid) {
            return stem;
        }
        let mapped: String = mid
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let trimmed = mapped.trim_matches('_');
        let cut: String = trimmed.chars().take(64).collect();
        let cut = cut.trim_matches('_');
        if cut.is_empty() {
            "preview".to_string()
        } else {
            cut.to_string()
        }
    }
    pub fn speak(
        _text: &str,
        char_name: &str,
        _message_id: Option<&str>,
    ) -> Result<TtsSpeakResult, String> {
        Err(format!(
            "TTS_SPEAK_UNIMPLEMENTED: this Phase-1 entry point synthesizes nothing for \
             character '{char_name}'. Use commands::tts_stt::tts_speak, which runs the real \
             engine and returns a written .wav path."
        ))
    }
}

#[cfg(test)]
mod mixed_storage_tests {
    use super::TtsSttService;
    #[test]
    fn long_mixed_ids_preserve_logical_identity_and_isolate_generations() {
        let a=format!("{}A", "x".repeat(80));
        let b=format!("{}B", "x".repeat(80));
        let first=TtsSttService::sanitize_message_id(&format!("sow-mix-v1-0123456789:{a}"));
        let second=TtsSttService::sanitize_message_id(&format!("sow-mix-v1-9876543210:{a}"));
        let other=TtsSttService::sanitize_message_id(&format!("sow-mix-v1-0123456789:{b}"));
        assert!(first.starts_with("sow_mix_v1_"));
        assert_eq!(first.len(),54);
        assert_ne!(first,second);
        assert_ne!(first,other);
        assert_eq!(&first[..43], &second[..43]);
        assert_ne!(&first[..43], &other[..43]);
        let first_file=format!("{first}.wav");
        let first_chunk=format!("{first}_s001.wav");
        let other_file=format!("{other}.wav");
        let second_file=format!("{second}.wav");
        assert!(TtsSttService::matches_message_audio_file(&a,&first_file));
        assert!(TtsSttService::matches_message_audio_file(&a,&second_file));
        assert!(!TtsSttService::matches_message_audio_file(&a,&other_file));
        let generation=format!("sow-mix-v1-0123456789:{a}");
        assert!(TtsSttService::matches_message_audio_file(&generation,&first_file));
        assert!(TtsSttService::matches_message_audio_file(&generation,&first_chunk));
        assert!(!TtsSttService::matches_message_audio_file(&generation,&second_file));
        assert!(!TtsSttService::matches_message_audio_file(&generation,&other_file));
        assert!(TtsSttService::matches_message_audio_file("msg-123","msg-123_s001.wav"));

    }
}

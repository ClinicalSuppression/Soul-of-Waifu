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
    fn mixed_storage_stem(logical_id: &str, generation: &str) -> Option<String> {
        if generation.len() != 10 || !generation.bytes().all(|b| b.is_ascii_hexdigit()) || logical_id.is_empty() {
            return None;
        }
        Some(format!("{}{}", Self::mixed_message_prefix(logical_id), generation.to_ascii_lowercase()))
    }
    pub fn resolve_generation_audio_path(char_name: &str, message_id: &str, generation: Option<&str>) -> Result<PathBuf, String> {
        match generation {
            Some(token) => {
                let stem = Self::mixed_storage_stem(message_id, token).ok_or("TTS_INVALID_GENERATION")?;
                Ok(Self::resolve_character_audio_dir(char_name).join(format!("{stem}.wav")))
            }
            None => Ok(Self::resolve_message_audio_path(char_name, message_id)),
        }
    }
    pub fn matches_generation_audio_file(message_id: &str, generation: &str, filename: &str) -> bool {
        let Some(stem) = filename.strip_suffix(".wav") else { return false; };
        Self::mixed_storage_stem(message_id, generation).is_some_and(|base| Self::exact_or_chunk(stem, &base))
    }
    fn is_chunk_suffix(suffix: &str) -> bool {
        suffix.strip_prefix("_s").is_some_and(|n|
            (3..=4).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
    }
    fn exact_or_chunk(stem: &str, base: &str) -> bool {
        stem == base || stem.strip_prefix(base).is_some_and(Self::is_chunk_suffix)
    }
    fn is_mixed_cache_stem(stem: &str) -> bool {
        let Some(rest)=stem.strip_prefix("sow_mix_v1_") else { return false; };
        let Some((hash, generation_and_chunk))=rest.split_once('_') else { return false; };
        if hash.len()!=32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) { return false; }
        let Some(generation)=generation_and_chunk.get(..10) else { return false; };
        generation.bytes().all(|b| b.is_ascii_hexdigit()) &&
            (generation_and_chunk.len()==10 || generation_and_chunk.get(10..).is_some_and(Self::is_chunk_suffix))
    }
    // Cache filenames are ASCII. Compare basenames conservatively rather than
    // resolving imported paths (which may point outside this data root or use
    // different slash/case/prefix conventions). A false match retains a cache
    // file; it never deletes an unrelated reference.
    pub fn audio_cache_key(path: &str) -> Option<String> {
        if path.starts_with("data:") || path.starts_with("blob:") { return None; }
        let leaf = path.rsplit(['/', '\\']).next()?;
        let leaf = leaf.split('?').next()?;
        let leaf = if leaf.as_bytes().get(1) == Some(&b':') && leaf.as_bytes()[0].is_ascii_alphabetic() { &leaf[2..] } else { leaf };
        let key = leaf.split(':').next()?.trim_end_matches([' ', '.']).to_ascii_lowercase();
        key.ends_with(".wav").then_some(key)
    }
    pub fn is_short_audio_cache_key(key: &str) -> bool {
        // On Windows a DOS 8.3 alias can have a different basename. Refuse
        // broad deletion when its long filename cannot be proven without
        // resolving an imported path from outside the cache.
        cfg!(windows) && key.strip_suffix(".wav").and_then(|stem| stem.rsplit_once('~'))
            .is_some_and(|(_, suffix)| !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()))
    }
    pub fn matches_message_audio_file(message_id: &str, filename: &str) -> bool {
        let Some(stem) = filename.strip_suffix(".wav") else { return false; };
        if Self::is_mixed_cache_stem(stem) {
            return stem.starts_with(&Self::mixed_message_prefix(message_id));
        }
        Self::exact_or_chunk(stem,&Self::sanitize_message_id(message_id))
    }
    pub fn matches_legacy_message_audio_file(message_id: &str, filename: &str) -> bool {
        let Some(stem) = filename.strip_suffix(".wav") else { return false; };
        !Self::is_mixed_cache_stem(stem) && Self::exact_or_chunk(stem, &Self::sanitize_message_id(message_id))
    }
    fn sanitize_message_id(mid: &str) -> String {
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
            let lower = cut.to_ascii_lowercase();
            if Self::is_mixed_cache_stem(&lower) ||
                lower.strip_prefix("legacy_").is_some_and(Self::is_mixed_cache_stem) {
                // A dot cannot occur in a normally sanitized ID. Reserve a
                // separate namespace for mixed-shaped and old escaped IDs,
                // including case variants on Windows. Hash the original ID
                // so exceptional IDs map independently. Old ambiguous files
                // remain available by explicit path and are not claimed here.
                use sha2::{Digest, Sha256};
                let hash = format!("{:x}", Sha256::digest(mid.as_bytes()));
                format!("sow_ordinary_v2.{}", &hash[..32])
            } else {
                cut.to_string()
            }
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
    fn audio_reference_keys_preserve_windows_and_relative_path_spellings() {
        for path in [r"C:\cache\RECORD.WAV", "C:/cache/Record.wav", r"\\?\C:\cache\record.wav", r"app\data\record.wav", "../record.wav", "C:record.wav", "record.wav. ", "record.wav:stream"] {
            assert_eq!(TtsSttService::audio_cache_key(path).as_deref(), Some("record.wav"), "{path}");
        }
        assert_ne!(TtsSttService::audio_cache_key("other.wav"),TtsSttService::audio_cache_key("record.wav"));
        assert_eq!(TtsSttService::audio_cache_key("data:audio/wav;base64,abc"),None);
        assert_eq!(TtsSttService::audio_cache_key("blob:record.wav"),None);
        assert_eq!(TtsSttService::is_short_audio_cache_key("record~1.wav"),cfg!(windows));
        assert!(!TtsSttService::is_short_audio_cache_key("record~abc.wav"));
    }
    #[test]
    fn imported_logical_id_cannot_alias_another_mixed_generation() {
        let imported = "sow-mix-v1-0123456789:actual-message";
        let actual = TtsSttService::mixed_storage_stem("actual-message", "0123456789").unwrap();
        let protected_file = format!("{actual}.wav");
        let ordinary = TtsSttService::sanitize_message_id(imported);
        assert_ne!(ordinary, actual);
        assert!(!TtsSttService::matches_message_audio_file(imported, &protected_file));
        assert!(TtsSttService::matches_message_audio_file(imported, &format!("{ordinary}.wav")));
        assert!(TtsSttService::matches_generation_audio_file("actual-message", "0123456789", &protected_file));
        assert!(!TtsSttService::matches_generation_audio_file(imported, "0123456789", &protected_file));
        assert!(!TtsSttService::matches_generation_audio_file("actual-message", "bad", &protected_file));
    }
    #[test]
    fn exceptional_ordinary_ids_cannot_alias_mixed_or_legacy_escape_names() {
        let mixed = TtsSttService::mixed_storage_stem("actual-message", "0123456789").unwrap();
        let escaped = format!("legacy_{mixed}");
        let uppercase = mixed.to_ascii_uppercase();
        let upper_escape = escaped.to_ascii_uppercase();
        let chunk = format!("{mixed}_s001");
        let ids = [&mixed, &escaped, &uppercase, &upper_escape, &chunk];
        let ordinary: Vec<_> = ids.iter().map(|id| TtsSttService::sanitize_message_id(id)).collect();
        for (i, stem) in ordinary.iter().enumerate() {
            assert!(stem.starts_with("sow_ordinary_v2."), "{}: {stem}", ids[i]);
            assert_ne!(stem.to_ascii_lowercase(), mixed.to_ascii_lowercase());
            assert_ne!(stem.to_ascii_lowercase(), escaped.to_ascii_lowercase());
            assert_ne!(*stem, TtsSttService::sanitize_message_id(stem));
            for (j, other) in ordinary.iter().enumerate() {
                if i != j { assert_ne!(stem, other); }
                assert_eq!(TtsSttService::matches_legacy_message_audio_file(ids[i], &format!("{other}.wav")), i == j);
                assert_eq!(TtsSttService::matches_message_audio_file(ids[i], &format!("{other}_s001.wav")), i == j);
            }
            assert!(!TtsSttService::matches_legacy_message_audio_file(ids[i], &format!("{escaped}.wav")));
            assert!(!TtsSttService::matches_message_audio_file(ids[i], &format!("{mixed}.wav")));
        }
        assert_eq!(TtsSttService::sanitize_message_id("msg-123"), "msg-123");
        assert!(TtsSttService::matches_generation_audio_file("actual-message", "0123456789", &format!("{mixed}.wav")));
    }
    #[test]
    fn long_mixed_ids_preserve_logical_identity_and_isolate_generations() {
        let a=format!("{}A", "x".repeat(80));
        let b=format!("{}B", "x".repeat(80));
        let first=TtsSttService::mixed_storage_stem(&a, "0123456789").unwrap();
        let second=TtsSttService::mixed_storage_stem(&a, "9876543210").unwrap();
        let other=TtsSttService::mixed_storage_stem(&b, "0123456789").unwrap();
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
        let generation="0123456789";
        assert!(TtsSttService::matches_generation_audio_file(&a,generation,&first_file));
        assert!(TtsSttService::matches_generation_audio_file(&a,generation,&first_chunk));
        assert!(!TtsSttService::matches_generation_audio_file(&a,generation,&second_file));
        assert!(!TtsSttService::matches_generation_audio_file(&a,generation,&other_file));
        assert!(TtsSttService::matches_message_audio_file("msg-123","msg-123_s001.wav"));
        assert!(!TtsSttService::matches_message_audio_file("sow",&first_file));
        assert!(!TtsSttService::matches_message_audio_file(&first,&first_file));
        assert!(!TtsSttService::matches_message_audio_file("sow_mix",&second_file));
        assert!(!TtsSttService::matches_message_audio_file("msg-1","msg-10.wav"));
        assert!(TtsSttService::matches_message_audio_file("msg-1","msg-1.wav"));
        assert!(TtsSttService::matches_message_audio_file("msg-1","msg-1_s001.wav"));
        assert!(!TtsSttService::matches_message_audio_file("msg-1","msg-1_something.wav"));


    }
}

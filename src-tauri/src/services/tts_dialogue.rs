#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VoiceRole {
    Dialogue,
    Narration,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct VoiceSpan {
    pub role: VoiceRole,
    pub text: String,
}

fn is_word(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn closing_quote(chars: &[char], at: usize, escaped: bool) -> Option<char> {
    let ch = chars[at];
    let close = match ch {
        '"' => '"',
        '\'' => '\'',
        '\u{201c}' => '\u{201d}',
        '\u{2018}' => '\u{2019}',
        '\u{ab}' => '\u{bb}',
        _ => return None,
    };
    if escaped {
        return None;
    }
    // Word boundaries distinguish apostrophes (including contractions and
    // possessives), but double quotes can directly border non-Latin words.
    // A double quote following a number can be a measurement, not an opener.
    if at > 0 && ((matches!(ch, '\'' | '\u{2018}') && is_word(chars[at - 1]))
        || (ch == '"' && chars[at - 1].is_numeric())) {
        return None;
    }
    Some(close)
}

fn closes(chars: &[char], at: usize, escaped: bool) -> bool {
    if escaped {
        return false;
    }
    let close = chars[at];
    // An apostrophe inside a contraction cannot close a quoted span.
    !(matches!(close, '\'' | '\u{2019}') && at + 1 < chars.len() && is_word(chars[at + 1]))
}

fn delimiter_index(ch: char) -> Option<usize> {
    match ch {
        '"' => Some(0),
        '\'' => Some(1),
        '\u{201d}' => Some(2),
        '\u{2019}' => Some(3),
        '\u{bb}' => Some(4),
        _ => None,
    }
}

/// Compute the nearest eligible closer strictly after each possible opener.
/// Escape parity and suffix lookup each take one pass, including malformed
/// messages made entirely of unmatched openers or backslashes.
fn matched_ends(chars: &[char]) -> Vec<Option<usize>> {
    let mut escaped = Vec::with_capacity(chars.len());
    let mut odd = false;
    for &ch in chars {
        escaped.push(odd);
        odd = if ch == '\\' { !odd } else { false };
    }
    let mut next = [None; 5];
    let mut ends = vec![None; chars.len()];
    for at in (0..chars.len()).rev() {
        if let Some(close) = closing_quote(chars, at, escaped[at]) {
            if let Some(index) = delimiter_index(close) {
                ends[at] = next[index];
            }
        }
        if let Some(index) = delimiter_index(chars[at]) {
            if closes(chars, at, escaped[at]) {
                next[index] = Some(at);
            }
        }
    }
    ends
}

fn push_span(out: &mut Vec<VoiceSpan>, role: VoiceRole, raw: &[char]) {
    let text: String = raw.iter().collect();
    let text = text.trim();
    if text.is_empty() {
        return;
    }
    // A punctuation-only interval (e.g. "Hello".) belongs to the
    // preceding phrase, rather than opening a new synthesis request.
    if text.chars().all(|c| matches!(c, '.' | ',' | '!' | '?' | ':' | ';' | '…')) {
        if let Some(previous) = out.last_mut() {
            previous.text.push_str(text);
            return;
        }
    }
    if let Some(previous) = out.last_mut() {
        if previous.role == role {
            previous.text.push(' ');
            previous.text.push_str(text);
            return;
        }
    }
    out.push(VoiceSpan { role, text: text.to_string() });
}

/// Route the complete message before normal TTS chunking, preserving order.
/// An unmatched opener remains narration: never discard text or retain
/// quotation state between messages.
pub(crate) fn split_voice_spans(text: &str) -> Vec<VoiceSpan> {
    let chars: Vec<char> = text.chars().collect();
    let ends = matched_ends(&chars);
    let mut spans = Vec::new();
    let mut i = 0;
    let mut narration_start = 0;
    while i < chars.len() {
        let Some(end) = ends[i] else {
            i += 1;
            continue;
        };
        push_span(&mut spans, VoiceRole::Narration, &chars[narration_start..i]);
        push_span(&mut spans, VoiceRole::Dialogue, &chars[i + 1..end]);
        i = end + 1;
        narration_start = i;
    }
    push_span(&mut spans, VoiceRole::Narration, &chars[narration_start..]);
    spans
}


// Personal, non-commercial modification under the project's SoW-SAL 1.0.
// Pure complete-message voice routing. No host, provider, credentials, or global state.

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(input: &str) -> Vec<(VoiceRole, String)> {
        split_voice_spans(input).into_iter().map(|span| (span.role, span.text)).collect()
    }

    fn expected(items: &[(VoiceRole, &str)]) -> Vec<(VoiceRole, String)> {
        items.iter().map(|(role, text)| (*role, (*text).to_string())).collect()
    }

    #[test]
    fn alternating_dialogue_and_narration() {
        use VoiceRole::*;
        assert_eq!(spans("Kitty opens the window. \"It's a lovely morning,\" she says. Birds sing. \"Let's take a walk.\""),
            expected(&[(Narration,"Kitty opens the window."),(Dialogue,"It's a lovely morning,"),(Narration,"she says. Birds sing."),(Dialogue,"Let's take a walk.")]));
    }

    #[test]
    fn supports_curly_guillemets_and_standalone_single_quotes() {
        use VoiceRole::*;
        assert_eq!(spans("She smiles. “Hello!” Then «Good morning.» She adds 'Come in.'"),
            expected(&[(Narration,"She smiles."),(Dialogue,"Hello!"),(Narration,"Then"),(Dialogue,"Good morning."),(Narration,"She adds"),(Dialogue,"Come in.")]));
    }

    #[test]
    fn contractions_possessives_and_measurements_are_not_delimiters() {
        use VoiceRole::*;
        assert_eq!(spans("She can't find James' book. A 6\" ruler lies nearby."),
            expected(&[(Narration,"She can't find James' book. A 6\" ruler lies nearby.")]));
        assert_eq!(spans("She says, 'Don't worry, it's safe.'"),
            expected(&[(Narration,"She says,"),(Dialogue,"Don't worry, it's safe.")]));
    }

    #[test]
    fn nested_quotes_and_escaped_quotes_stay_inside_dialogue() {
        use VoiceRole::*;
        assert_eq!(spans("“She called it 'home'.”"),
            expected(&[(Dialogue,"She called it 'home'.")]));
        assert_eq!(spans(r#"She says: "The sign reads \"OPEN\" today." "#),
            expected(&[(Narration,"She says:"),(Dialogue,r#"The sign reads \"OPEN\" today."#)]));
    }

    #[test]
    fn malformed_quotes_keep_text_and_do_not_leak_state() {
        use VoiceRole::*;
        assert_eq!(spans("Narration. \"An unfinished sentence"),
            expected(&[(Narration,"Narration. \"An unfinished sentence")]));
        assert_eq!(spans("A new message."), expected(&[(Narration,"A new message.")]));
        assert_eq!(spans("Beginning. \"Hi!\" Then “unclosed"),
            expected(&[(Narration,"Beginning."),(Dialogue,"Hi!"),(Narration,"Then “unclosed")]));
    }

    #[test]
    fn unmatched_opener_does_not_hide_later_independent_dialogue() {
        use VoiceRole::*;
        assert_eq!(spans("'Tis late. \"Good night.\""),
            expected(&[(Narration,"'Tis late."),(Dialogue,"Good night.")]));
    }

    #[test]
    fn empty_delimiters_punctuation_and_adjacent_spans() {
        use VoiceRole::*;
        assert!(spans("   ").is_empty());
        assert_eq!(spans("\"Hello\". \"Again!\""), expected(&[(Dialogue,"Hello. Again!")]));
        assert_eq!(spans("Before \"\" after."), expected(&[(Narration,"Before after.")]));
        assert_eq!(spans("No quotes."), expected(&[(Narration,"No quotes.")]));
    }

    #[test]
    fn long_multiline_dialogue_is_classified_before_chunking() {
        use VoiceRole::*;
        let dialogue = "A long sentence. ".repeat(100);
        let input = format!("She starts. “{}\nThe final line.” She stops.",dialogue);
        let parts=spans(&input);
        assert_eq!(parts.len(),3);
        assert_eq!(parts[1].0,Dialogue);
        assert_eq!(parts[1].1, format!("{}\nThe final line.",dialogue));
        assert_eq!(parts[2],(Narration,"She stops.".to_string()));
    }
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct VoicePart {
    pub voice: String,
    pub text: String,
}

/// Plan every request, including the global chunk cap, before synthesis.
pub(crate) fn plan_voice_parts<F>(
    text: &str,
    dialogue_voice: &str,
    narration_voice: &str,
    max_parts: usize,
    mut chunker: F,
) -> Result<Vec<VoicePart>, String>
where
    F: FnMut(&str) -> Result<Vec<String>, String>,
{
    let narrator = narration_voice.trim();
    let dialogue = dialogue_voice.trim();
    if narrator.is_empty() || dialogue.is_empty()
        || narrator == dialogue
        || narrator.chars().count() > 256
        || narrator.chars().any(char::is_control)
    {
        return Err("CUSTOM_NARRATOR_VOICE: configure a distinct narrator voice ID.".to_string());
    }
    let mut parts = Vec::new();
    for span in split_voice_spans(text) {
        let voice = match span.role {
            VoiceRole::Dialogue => dialogue,
            VoiceRole::Narration => narrator,
        };
        for text in chunker(&span.text)? {
            if text.trim().is_empty() {
                return Err("TTS_EMPTY_TEXT".to_string());
            }
            if parts.len() >= max_parts {
                return Err(format!("TTS_TOO_LONG: mixed speech exceeds the limit of {} chunks.", max_parts));
            }
            parts.push(VoicePart { voice: voice.to_string(), text });
        }
    }
    if parts.is_empty() {
        return Err("TTS_EMPTY_TEXT".to_string());
    }
    Ok(parts)
}


#[cfg(test)]
mod planner_tests {
    use super::*;

    #[test]
    fn chunks_never_lose_their_role_even_when_quote_exceeds_a_request() {
        let result = plan_voice_parts(
            "She paused. \"First sentence. Second sentence.\" She left.",
            "kitty", "amelia", 10,
            |s| Ok(s.split_whitespace().map(str::to_string).collect()),
        ).unwrap();
        assert_eq!(result.iter().map(|p|p.voice.as_str()).collect::<Vec<_>>(),
            vec!["amelia","amelia","kitty","kitty","kitty","kitty","amelia","amelia"]);
        assert_eq!(result.iter().map(|p|p.text.as_str()).collect::<Vec<_>>(),
            vec!["She","paused.","First","sentence.","Second","sentence.","She","left."]);
    }

    #[test]
    fn all_parts_are_planned_and_bounded_before_any_synthesis() {
        let input = "She looks up. \"Hello.\" She waves.";
        assert!(plan_voice_parts(input, "kitty", "amelia", 2, |s| Ok(vec![s.to_string()])).is_err());
        assert!(plan_voice_parts(input, "", "amelia", 10, |s| Ok(vec![s.to_string()])).is_err());
        assert!(plan_voice_parts(input, "kitty", "", 10, |s| Ok(vec![s.to_string()])).is_err());
        assert!(plan_voice_parts(input, "kitty", "kitty", 10, |s| Ok(vec![s.to_string()])).is_err());
        assert!(plan_voice_parts(input, "kitty", "amelia", 10, |_| Err("chunker failed".into())).is_err());
        assert!(plan_voice_parts("  ", "kitty", "amelia", 10, |s| Ok(vec![s.to_string()])).is_err());
    }
}


#[cfg(test)]
mod review_tests {
    use super::*;
    #[test]
    fn straight_double_quotes_route_dialogue_next_to_japanese_words() {
        let spans = split_voice_spans("\u{5f7c}\u{5973}\u{306f}\"\u{3053}\u{3093}\u{306b}\u{3061}\u{306f}\"\u{3068}\u{8a00}\u{3063}\u{305f}\u{3002}");
        assert_eq!(spans.iter().map(|s| s.role).collect::<Vec<_>>(), vec![VoiceRole::Narration, VoiceRole::Dialogue, VoiceRole::Narration]);
        assert_eq!(spans[1].text, "\u{3053}\u{3093}\u{306b}\u{3061}\u{306f}");
        let spans = split_voice_spans("\"\u{3053}\u{3093}\u{306b}\u{3061}\u{306f}\"\u{3068}\u{5f7c}\u{5973}\u{306f}\u{8a00}\u{3063}\u{305f}\u{3002}");
        assert_eq!(spans.iter().map(|s| s.role).collect::<Vec<_>>(), vec![VoiceRole::Dialogue, VoiceRole::Narration]);
    }

    #[test]
    fn long_malformed_openers_and_escapes_keep_all_text() {
        for input in ["\u{201c}".repeat(54_000), "\\".repeat(54_000)] {
            let start = std::time::Instant::now();
            let spans = split_voice_spans(&input);
            assert_eq!(spans, vec![VoiceSpan { role: VoiceRole::Narration, text: input }]);
            assert!(start.elapsed() < std::time::Duration::from_secs(5), "malformed quotes must not trigger quadratic scans");
        }
    }
}

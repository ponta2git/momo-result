use std::collections::BTreeMap;

const SHARPENED_CONFLICT_CONFIDENCE_THRESHOLD: f64 = 0.6;
const SEVEN_ONE_CONFLICT_CONFIDENCE_THRESHOLD: f64 = 0.75;

#[derive(Clone, Debug)]
pub(crate) struct PsmAttempt {
    pub(crate) text: String,
    pub(crate) count: Option<u32>,
    pub(crate) confidence: Option<f64>,
}

#[derive(Clone, Debug)]
pub(crate) struct CountRecognition {
    pub(crate) raw_text: String,
    pub(crate) count: Option<u32>,
    pub(crate) confidence: Option<f64>,
}

pub(crate) fn parse_count(value: &str) -> Option<u32> {
    if matches!(value.trim(), "|" | "｜") {
        return Some(1);
    }
    for candidate in value.split('|').rev() {
        let digits: String = candidate.chars().filter_map(count_alias).collect();
        if !digits.is_empty() {
            if digits.len() > 1 && digits.starts_with('0') {
                return Some(0);
            }
            if let Ok(count) = digits.parse::<u32>() {
                return Some(count);
            }
        }
    }
    None
}

pub(crate) fn is_pure_pipe_noise(value: &str) -> bool {
    let cleaned = value.trim();
    !cleaned.is_empty()
        && cleaned
            .chars()
            .all(|character| character.is_whitespace() || "|｜Ili".contains(character))
}

pub(crate) fn vote_count(attempts: &[PsmAttempt]) -> (Option<u32>, Option<f64>) {
    let votes = attempts.iter().filter_map(|attempt| {
        Some(Vote::new(
            attempt.count?,
            &attempt.text,
            attempt.text.len(),
            attempt.confidence,
        ))
    });
    best_vote(votes).map_or((None, None), |vote| (Some(vote.count), vote.confidence))
}

pub(crate) fn select_count_recognition(
    primary: &CountRecognition,
    fallbacks: &[CountRecognition],
    maximum_plausible_count: u32,
) -> CountRecognition {
    let candidates = std::iter::once(primary).chain(fallbacks);
    let raw_text = combined_raw_text(candidates.clone());
    let mut pool: Vec<_> = candidates.filter(|result| result.count.is_some()).collect();
    let plausible = |result: &&CountRecognition| {
        result
            .count
            .is_some_and(|count| count <= maximum_plausible_count)
    };
    if pool.iter().any(plausible) {
        pool.retain(plausible);
    } else if let Some((count, confidence)) =
        recover_common_leading_digit(&pool, maximum_plausible_count)
    {
        return recognition(raw_text, Some(count), confidence);
    }
    if let Some((count, confidence)) =
        recover_otsu_zero_alias(primary, fallbacks, maximum_plausible_count)
            .or_else(|| recover_weak_seven_alias(primary, fallbacks, maximum_plausible_count))
    {
        return recognition(raw_text, Some(count), confidence);
    }
    let votes = pool.iter().filter_map(|result| {
        let text = &result.raw_text;
        let shortest = text_pieces(text).map(str::len).min().unwrap_or(text.len());
        Some(Vote::new(result.count?, text, shortest, result.confidence))
    });
    let Some(winner) = best_vote(votes) else {
        return recognition(raw_text, None, None);
    };
    recognition(
        raw_text,
        Some(winner.count),
        winner.attenuated_confidence(pool.len()),
    )
}

fn recover_common_leading_digit(
    valid: &[&CountRecognition],
    maximum_plausible_count: u32,
) -> Option<(u32, Option<f64>)> {
    let mut candidates = valid
        .iter()
        .filter_map(|result| leading_digit_candidate(result, maximum_plausible_count));
    let (first, mut confidence) = candidates.next()?;
    for (digit, other) in candidates {
        if digit != first {
            return None;
        }
        confidence = maximum_confidence([confidence, other].into_iter());
    }
    Some((first, confidence))
}

fn recover_otsu_zero_alias(
    primary: &CountRecognition,
    fallbacks: &[CountRecognition],
    maximum_plausible_count: u32,
) -> Option<(u32, Option<f64>)> {
    let [sharpened, otsu, ..] = fallbacks else {
        return None;
    };
    let otsu_count = single_plausible_nonzero_digit(otsu, maximum_plausible_count)?;
    let sharpened_count = single_plausible_nonzero_digit(sharpened, maximum_plausible_count)?;
    if primary.count == Some(0)
        && !primary
            .raw_text
            .chars()
            .any(|character| character.is_ascii_digit())
        && otsu_count != sharpened_count
        && sharpened.confidence.unwrap_or(0.0) < SHARPENED_CONFLICT_CONFIDENCE_THRESHOLD
    {
        Some((otsu_count, otsu.confidence))
    } else {
        None
    }
}

fn recover_weak_seven_alias(
    primary: &CountRecognition,
    fallbacks: &[CountRecognition],
    maximum_plausible_count: u32,
) -> Option<(u32, Option<f64>)> {
    if maximum_plausible_count < 7 {
        return None;
    }
    let [sharpened, otsu, ..] = fallbacks else {
        return None;
    };
    if !has_exact_piece(otsu, 1) {
        return None;
    }
    let non_otsu = [primary, sharpened];
    let seven_candidates: Vec<&CountRecognition> = non_otsu
        .iter()
        .copied()
        .filter(|result| result.count == Some(7))
        .collect();
    let has_other_digit = non_otsu
        .iter()
        .any(|result| result.count.is_some_and(|count| count != 7));
    let seven_confidence =
        maximum_confidence(seven_candidates.iter().map(|result| result.confidence)).unwrap_or(0.0);
    if !seven_candidates.is_empty()
        && !has_other_digit
        && seven_confidence <= SEVEN_ONE_CONFLICT_CONFIDENCE_THRESHOLD
    {
        Some((1, otsu.confidence))
    } else {
        None
    }
}

fn leading_digit_candidate(
    result: &CountRecognition,
    maximum_plausible_count: u32,
) -> Option<(u32, Option<f64>)> {
    text_pieces(&result.raw_text).find_map(|piece| {
        let mut digits = piece.chars().filter(char::is_ascii_digit);
        let leading = digits.next()?.to_digit(10)?;
        digits.next()?;
        (leading > 0 && leading <= maximum_plausible_count).then_some((leading, result.confidence))
    })
}

fn single_plausible_nonzero_digit(
    result: &CountRecognition,
    maximum_plausible_count: u32,
) -> Option<u32> {
    let count = result.count?;
    if count == 0 || count > maximum_plausible_count.min(9) || !has_exact_piece(result, count) {
        return None;
    }
    Some(count)
}

fn has_exact_piece(result: &CountRecognition, count: u32) -> bool {
    let expected = count.to_string();
    text_pieces(&result.raw_text).any(|piece| piece == expected)
}

// The two voting stages use the same tie-breaks. Only the definition of text length
// differs: a full segmentation result versus its shortest non-empty snippet.
struct Vote {
    count: u32,
    has_digit: bool,
    support: usize,
    confidence: Option<f64>,
    shortest: usize,
}

impl Vote {
    fn new(count: u32, text: &str, shortest: usize, confidence: Option<f64>) -> Self {
        Self {
            count,
            has_digit: text.bytes().any(|byte| byte.is_ascii_digit()),
            support: 1,
            confidence,
            shortest,
        }
    }

    fn combine(&mut self, other: &Self) {
        self.has_digit |= other.has_digit;
        self.support += other.support;
        self.confidence = maximum_confidence([self.confidence, other.confidence].into_iter());
        self.shortest = self.shortest.min(other.shortest);
    }

    fn preference(&self, other: &Self) -> std::cmp::Ordering {
        self.has_digit
            .cmp(&other.has_digit)
            .then_with(|| self.support.cmp(&other.support))
            .then_with(|| {
                self.confidence
                    .unwrap_or(0.0)
                    .total_cmp(&other.confidence.unwrap_or(0.0))
            })
            .then_with(|| other.shortest.cmp(&self.shortest))
            .then_with(|| other.count.cmp(&self.count))
    }

    fn attenuated_confidence(&self, pool_size: usize) -> Option<f64> {
        let group_size = u32::try_from(self.support).ok()?;
        let pool_size = u32::try_from(pool_size).ok()?;
        let agreement = f64::from(group_size) / f64::from(pool_size);
        Some(self.confidence? * 0.5_f64.mul_add(agreement, 0.5))
    }
}

fn best_vote(votes: impl Iterator<Item = Vote>) -> Option<Vote> {
    let mut grouped = BTreeMap::new();
    for vote in votes {
        grouped
            .entry(vote.count)
            .and_modify(|group: &mut Vote| group.combine(&vote))
            .or_insert(vote);
    }
    grouped.into_values().max_by(Vote::preference)
}

fn maximum_confidence(values: impl Iterator<Item = Option<f64>>) -> Option<f64> {
    values.flatten().max_by(f64::total_cmp)
}

fn combined_raw_text<'a>(candidates: impl Iterator<Item = &'a CountRecognition>) -> String {
    let mut snippets = Vec::new();
    for candidate in candidates {
        let text = candidate.raw_text.as_str();
        if !text.is_empty() && !snippets.contains(&text) {
            snippets.push(text);
        }
    }
    snippets.join(" | ")
}

const fn recognition(
    raw_text: String,
    count: Option<u32>,
    confidence: Option<f64>,
) -> CountRecognition {
    CountRecognition {
        raw_text,
        count,
        confidence,
    }
}

fn text_pieces(value: &str) -> impl Iterator<Item = &str> {
    value
        .split('|')
        .map(str::trim)
        .filter(|piece| !piece.is_empty())
}

const fn count_alias(character: char) -> Option<char> {
    if character.is_ascii_digit() {
        return Some(character);
    }
    match character {
        'Ｏ' | 'O' | 'o' | 'ｏ' => Some('0'),
        'I' | 'l' | 'i' | '｜' => Some('1'),
        _ => None,
    }
}

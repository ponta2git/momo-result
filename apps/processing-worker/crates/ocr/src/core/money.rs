use std::{borrow::Cow, cmp::Reverse, collections::BTreeMap, sync::LazyLock};

use regex::Regex;

const MINUS_SIGNS: &str = "-−ー一–—‐";
const MAN_YEN_PER_OKU: i64 = 10_000;

static MONEY_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    static_regex(
        r"(?P<sign>[-−ー一–—‐])?\s*(?:(?P<oku>[0-9]+)\s*億\s*(?:(?P<oku_man>[0-9]+)\s*万\s*)?|(?P<man>[0-9]+)\s*万\s*|(?P<bare>[0-9]+)\s*)[円口幅]",
    )
});
static PARTIAL_OKU_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    static_regex(r"(?P<sign>[-−ー一–—‐])?\s*(?P<oku>[0-9]+)\s*億\s*(?P<man>[0-9]{3,4})")
});
static DIGIT_FALLBACK_PATTERN: LazyLock<Regex> = LazyLock::new(|| static_regex(r"[0-9]{5,8}"));
static MINUS_ONE_HUNDREDS_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| static_regex(r"(?P<sign>[-−ー一–—‐])\s*[\]}]\s*(?P<rest>[0-9]{2})\s*万"));

#[expect(
    clippy::expect_used,
    reason = "invalid static regex literals are developer defects exercised by capability tests"
)]
fn static_regex(pattern: &'static str) -> Regex {
    Regex::new(pattern).expect("static OCR money regex must compile")
}

#[derive(Clone, Copy)]
struct Candidate {
    amount: i64,
    score: u8,
}

pub(crate) fn parse_money_man_yen(value: &str) -> Option<i64> {
    let normalized = normalize_units(value);
    let preferred =
        select_candidate(unit_candidates(&normalized).chain(partial_oku_candidates(&normalized)));
    match preferred {
        Some(amount) if amount != 0 => preferred,
        _ => select_candidate(digit_fallback_candidates(&normalized)).or(preferred),
    }
}

pub(crate) fn parse_revenue_man_yen(value: &str) -> Option<i64> {
    parse_money_man_yen(value).or_else(|| zero_revenue_alias(value).then_some(0))
}

pub(crate) fn has_unit_bearing_money_text(value: &str) -> bool {
    MONEY_PATTERN.is_match(&normalize_units(value))
}

fn unit_candidates(value: &str) -> impl Iterator<Item = Candidate> {
    MONEY_PATTERN.captures_iter(value).filter_map(|captures| {
        let matched = captures.get(0)?;
        let sign = sign_for_match(value, matched.start(), captures.name("sign"));
        let oku = capture_integer(&captures, "oku");
        let oku_man = capture_integer(&captures, "oku_man");
        let man = capture_integer(&captures, "man");
        let bare = capture_integer(&captures, "bare");
        match (oku, oku_man, man, bare) {
            (Some(oku_value), Some(man_value), None, None) => Some(Candidate {
                amount: sign
                    * (oku_value
                        .checked_mul(MAN_YEN_PER_OKU)?
                        .checked_add(man_value)?),
                score: 4,
            }),
            (Some(oku_value), None, None, None) => Some(Candidate {
                amount: sign * oku_value.checked_mul(MAN_YEN_PER_OKU)?,
                score: 3,
            }),
            (None, None, Some(man_value), None) => Some(Candidate {
                amount: sign * man_value,
                score: 2,
            }),
            (None, None, None, Some(bare_value)) => Some(Candidate {
                amount: sign * bare_value,
                score: 1,
            }),
            _ => None,
        }
    })
}

fn partial_oku_candidates(value: &str) -> impl Iterator<Item = Candidate> {
    PARTIAL_OKU_PATTERN
        .captures_iter(value)
        .filter_map(|captures| {
            let matched = captures.get(0)?;
            if value
                .get(matched.end()..)
                .and_then(|suffix| suffix.chars().next())
                .is_some_and(|character| character.is_ascii_digit())
            {
                return None;
            }
            let sign = sign_for_match(value, matched.start(), captures.name("sign"));
            let oku = capture_integer(&captures, "oku")?;
            let man = capture_integer(&captures, "man")?;
            Some(Candidate {
                amount: sign * oku.checked_mul(MAN_YEN_PER_OKU)?.checked_add(man)?,
                score: 3,
            })
        })
}

fn digit_fallback_candidates(value: &str) -> impl Iterator<Item = Candidate> {
    DIGIT_FALLBACK_PATTERN
        .find_iter(value)
        .filter_map(|matched| {
            let bounded_left = value
                .get(..matched.start())
                .and_then(|prefix| prefix.chars().next_back())
                .is_none_or(|character| !character.is_ascii_digit());
            let bounded_right = value
                .get(matched.end()..)
                .and_then(|suffix| suffix.chars().next())
                .is_none_or(|character| !character.is_ascii_digit());
            if !bounded_left || !bounded_right {
                return None;
            }
            let digits = matched.as_str();
            let retained = if digits.len() >= 7 {
                digits.get(..digits.len().saturating_sub(2))?
            } else {
                digits.get(..digits.len().saturating_sub(1))?
            };
            retained
                .parse::<i64>()
                .ok()
                .map(|amount| Candidate { amount, score: 0 })
        })
}

fn capture_integer(captures: &regex::Captures<'_>, name: &str) -> Option<i64> {
    captures.name(name)?.as_str().parse::<i64>().ok()
}

fn sign_for_match(value: &str, start: usize, sign_match: Option<regex::Match<'_>>) -> i64 {
    let Some(sign_match) = sign_match else {
        return 1;
    };
    let previous = value
        .get(..start)
        .and_then(|prefix| prefix.chars().next_back());
    if previous.is_some_and(is_name_letter) || !MINUS_SIGNS.contains(sign_match.as_str()) {
        1
    } else {
        -1
    }
}

fn normalize_units(value: &str) -> String {
    let mut normalized = String::with_capacity(value.len());
    let mut chars = value.chars();
    let mut previous_digit = false;
    while let Some(character) = chars.next() {
        let replacement = match character {
            '借' | '信' | '僧'
                if previous_digit
                    && chars
                        .clone()
                        .find(|c| !c.is_whitespace())
                        .is_some_and(|c| c.is_ascii_digit()) =>
            {
                '億'
            }
            '口' | '幅' if previous_digit => '円',
            'ら' if normalized
                .strip_suffix(' ')
                .unwrap_or(&normalized)
                .ends_with(|c: char| MINUS_SIGNS.contains(c)) =>
            {
                '5'
            }
            '/' | '／' if normalized.ends_with('億') => '7',
            _ => character,
        };
        normalized.push(replacement);
        if !character.is_whitespace() {
            previous_digit = character.is_ascii_digit();
        }
    }
    if let Cow::Owned(repaired) =
        MINUS_ONE_HUNDREDS_PATTERN.replace_all(&normalized, "${sign}1${rest}万")
    {
        normalized = repaired;
    }
    // Keep separators through glyph repair so removing them cannot introduce a new repair.
    normalized.retain(|c| !matches!(c, ',' | '，'));
    normalized
}

fn select_candidate(candidates: impl Iterator<Item = Candidate>) -> Option<i64> {
    // Prefer nonzero amounts, then frequency, strongest evidence and earliest observation.
    let mut votes = BTreeMap::new();
    for (index, candidate) in candidates.enumerate() {
        let (count, score, _) =
            votes
                .entry(candidate.amount)
                .or_insert((0_usize, 0, Reverse(index)));
        *count += 1;
        *score = (*score).max(candidate.score);
    }
    votes
        .into_iter()
        .max_by_key(|(amount, vote)| (*amount != 0, *vote))
        .map(|(amount, _)| amount)
}

fn zero_revenue_alias(value: &str) -> bool {
    value.match_indices("社長").any(|(index, marker)| {
        let suffix_start = index.saturating_add(marker.len());
        let suffix: String = value
            .get(suffix_start..)
            .unwrap_or_default()
            .chars()
            .take(20)
            .collect();
        let lower = suffix.to_ascii_lowercase();
        (lower.contains('0') || lower.contains('o'))
            && (lower.contains('f')
                || lower.contains('n')
                || lower.contains('m')
                || suffix
                    .chars()
                    .any(|character| "万円口幅".contains(character)))
    })
}

fn is_name_letter(character: char) -> bool {
    character.is_ascii_alphabetic()
        || ('ぁ'..='ん').contains(&character)
        || ('ァ'..='ヴ').contains(&character)
        || ('一'..='龥').contains(&character)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranked_early_stop_requires_unit_bearing_money_evidence() {
        assert!(!has_unit_bearing_money_text("いーゆー社長 41841204"));
        assert!(has_unit_bearing_money_text("いーゆー社長 4億4120万円"));
    }

    #[test]
    fn bounded_glyph_repairs_preserve_game_money_units() {
        assert_eq!(parse_money_man_yen("NO11社長 2億/600万円"), Some(27_600));
        assert_eq!(parse_money_man_yen("ぽんた社長 -] 00万円"), Some(-100));
        assert_eq!(
            normalize_units("1 借 2，345万口 8 幅"),
            "1 億 2345万口 8 円"
        );
        assert_eq!(
            normalize_units("−ら万 - ら万 -  ら万"),
            "−5万 - 5万 -  ら万"
        );
        assert_eq!(normalize_units("1,借2 -，ら 億／"), "1借2 -ら 億7");
    }

    #[test]
    fn amount_votes_keep_first_ties_and_fallback_only_for_missing_or_zero() {
        assert_eq!(parse_money_man_yen("9万円 | 1万円"), Some(9));
        assert_eq!(parse_money_man_yen("9円 | 1万円"), Some(1));
        assert_eq!(parse_money_man_yen("9円 | 1万円 | 9円"), Some(9));
        assert_eq!(parse_money_man_yen("0円 | 123450"), Some(12_345));
        assert_eq!(parse_money_man_yen("0円 | 9万円 | 123450"), Some(9));
    }

    #[test]
    fn partial_amounts_and_digit_fallback_respect_digit_boundaries() {
        for (text, expected) in [
            ("1万円", Some(1)),
            ("1億23", None),
            ("1億234", Some(10_234)),
            ("1億2345", Some(12_345)),
            ("1234", None),
            ("12345", Some(1_234)),
            ("123456", Some(12_345)),
            ("1234567", Some(12_345)),
            ("12345678", Some(123_456)),
            ("123456789", None),
        ] {
            assert_eq!(parse_money_man_yen(text), expected, "{text}");
        }
    }
}

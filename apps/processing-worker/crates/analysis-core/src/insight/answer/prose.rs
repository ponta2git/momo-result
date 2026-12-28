//! Narrow rejection rules for definite contradictions and non-player copy.
//! The prompt guides qualitative choices. Do not infer semantic correctness
//! from word counts or require particular phrasing for an otherwise valid play.
use serde_json::Value;

use super::{DisplayNames, Result, contains, fold, invalid};

fn numeric(text: &str, names: &DisplayNames) -> bool {
    let mut opponents = names.opponents_in(text);
    let mut end = 0;
    text.char_indices().any(|(offset, ch)| {
        // Allow digits inside an identified name such as Player2. Pure
        // numbers, condition references and quantities remain restricted.
        if ch.is_numeric() && offset >= end {
            let Some((start, name)) = opponents.find(|(i, name)| *i + name.len() > offset) else {
                return true;
            };
            if offset < start
                || !name.starts_with(char::is_alphabetic)
                || name
                    .strip_prefix('H')
                    .is_some_and(|rest| rest.starts_with(char::is_numeric))
            {
                return true;
            }
            end = start + name.len();
        }
        (ch.is_numeric() || "〇零一二三四五六七八九十百千万".contains(ch))
            && text.get(offset + ch.len_utf8()..).is_some_and(|tail| {
                [
                    "位",
                    "番手",
                    "戦",
                    "試合",
                    "件",
                    "割",
                    "回",
                    "組",
                    "万円",
                    "円",
                    "勝",
                    "敗",
                    "％",
                    "%",
                    "ポイント",
                ]
                .iter()
                .any(|suffix| tail.starts_with(suffix))
            })
    })
}

// The ban must survive separators, mixed scripts and half-width kana. Fold
// only the syllables needed here, without touching names or rendered copy.
fn banned_card(text: &str) -> bool {
    let compact = text
        .chars()
        .filter(|c| c.is_alphanumeric())
        .map(|c| match c {
            'ト' | 'ﾄ' => 'と',
            'ウ' | 'ｳ' => 'う',
            'ミ' | 'ﾐ' => 'み',
            'ン' | 'ﾝ' => 'ん',
            _ => c,
        })
        .collect::<String>();
    contains(&compact, &["冬眠", "とうみん"])
}

// Only clear lexical conflicts are blocked here. Strategic quality and free
// paraphrases still need a reader's judgment in the pre-release comparison.
pub(super) fn validate(value: &Value, field: &'static str, names: &DisplayNames) -> Result<()> {
    let Some(fields) = value.as_object() else {
        return Err(invalid(field, "shape"));
    };
    for (key, item) in fields {
        if matches!(
            key.as_str(),
            "status"
                | "condition"
                | "verdict"
                | "presentation"
                | "evidence"
                | "refs"
                | "holdRefs"
                | "actions"
        ) {
            continue;
        }
        let raw = item.as_str().unwrap_or_default();
        let s = fold(raw);
        if s.is_empty() || raw.chars().any(char::is_control) || raw.len() > 4096 {
            return Err(invalid(field, "prose"));
        }
        if banned_card(&s)
            || contains(
                &s,
                &[
                    "眠らせ",
                    "眠らす",
                    "相手を寝か",
                    "全員を休ま",
                    "行動不能",
                    "全員の動きを止",
                ],
            )
        {
            return Err(invalid(field, "forbidden_action"));
        }
        if numeric(&s, names)
            || contains(
                &s,
                &[
                    "X-",
                    "Y-",
                    "Z-",
                    "<",
                    ">",
                    "://",
                    "@",
                    "\u{202e}",
                    "試合メモ",
                    "下書き",
                ],
            )
        {
            return Err(invalid(field, "restricted_text"));
        }
        if field != "reviews"
            && key != "hold"
            && contains(
                &s,
                &[
                    "試合数が少",
                    "比較できません",
                    "分析の限界",
                    "記録されていま",
                    "未記録",
                    "反例が",
                    "限られた試合",
                ],
            )
        {
            return Err(invalid(field, "limitations_in_body"));
        }
        if field != "reviews" && !matches!(key.as_str(), "basis" | "far" | "after") {
            public_copy(&s, key, field, names)?;
        }
        recorded(&s, field)?;
    }
    Ok(())
}

fn recorded(words: &str, field: &'static str) -> Result<()> {
    for sentence in words.split(['。', '!', '?']) {
        if assumes_arrival(sentence) {
            return Err(invalid(field, "assumed_arrival"));
        }
        if contains(
            sentence,
            &[
                "必ず勝",
                "確実に勝",
                "勝因は",
                "敗因は",
                "原因です",
                "使ったから勝",
                "おかげで勝て",
                "せいで負け",
            ],
        ) || (contains(
            sentence,
            &[
                "カードを使った",
                "カードを使いまし",
                "手札にあった",
                "手札を温存した",
                "手札を残した",
                "を買いました",
                "直行しました",
                "を選びました",
                "手札が多かった",
            ],
        ) && !contains(
            sentence,
            &[
                "可能性",
                "かもしれ",
                "なら",
                "とすれば",
                "と仮定",
                "とき",
                "場合",
                "としても",
                "分かりません",
                "わかりません",
            ],
        )) {
            return Err(invalid(field, "unrecorded_fact"));
        }
    }
    Ok(())
}

fn public_copy(words: &str, key: &str, field: &'static str, names: &DisplayNames) -> Result<()> {
    let line = words.trim_end_matches(['。', '!', '?']);
    // Event counts, stability and counterexamples are rendered locally.
    // Also guard abstentions, which appear in the evidence dialog.
    if contains(
        line,
        &[
            "反例",
            "過半数",
            "半数以上",
            "半数を",
            "開催内",
            "開催ごと",
            "同じ開催",
            "各開催",
            "どの開催",
            "開催を除",
            "開催を外",
            "開催を順",
            "開催を一つ",
        ],
    ) {
        return Err(invalid(field, "unverified_breakdown"));
    }
    if key == "question"
        && matches!(
            line,
            "選ぶ手" | "状況で選ぶ手" | "どうしますか" | "どちらにしますか" | "どの手を選びますか"
        )
    {
        return Err(invalid("question", "missing_decision"));
    }
    if key == "switch"
        && matches!(
            line,
            "状況次第です" | "臨機応変に" | "臨機応変に対応します" | "状況に応じて切り替えます"
        )
    {
        return Err(invalid("switch", "missing_trigger"));
    }
    for sentence in words.split(['。', '!', '?']) {
        if describes_processing(sentence) {
            return Err(invalid(field, "processing_comment"));
        }
        if contains(
            sentence,
            &[
                "な性格です",
                "な性格なので",
                "タイプの人です",
                "タイプです",
                "癖があります",
            ],
        ) && (contains(sentence, &["あなたは", "あなたが"])
            || names.opponents_in(sentence).any(|(at, actor)| {
                sentence
                    .get(at + actor.len()..)
                    .is_some_and(|tail| tail.starts_with(['は', 'が']))
            }))
        {
            return Err(invalid(field, "unsupported_trait"));
        }
    }
    Ok(())
}

// A concrete limitation belongs in the evidence panel. A status report on
// the engine or an unexplained assertion of comparability never helps a move.
fn describes_processing(sentence: &str) -> bool {
    if contains(
        sentence,
        &[
            "推論エンジン",
            "推測エンジン",
            "生成モデル",
            "このモデルでは",
            "このAIでは",
            "出力スキーマ",
        ],
    ) {
        return true;
    }
    [
        "比較できます",
        "比較ができます",
        "比較可能です",
        "比較が可能です",
        "分析できます",
    ]
    .iter()
    .any(|ending| {
        sentence.strip_suffix(ending).is_some_and(|prefix| {
            matches!(
                prefix,
                "" | "いずれも" | "どちらも" | "両方とも" | "両者の" | "すべて" | "全て"
            )
        })
    })
}

// Only reject explicit assertions that merely being in reach has already
// changed the destination. A conditional on a completed arrival is sound.
fn assumes_arrival(sentence: &str) -> bool {
    let Some((before, outcome)) = sentence.rsplit_once("目的地") else {
        return false;
    };
    let change = outcome.strip_prefix(['が', 'は']).is_some_and(|effect| {
        matches!(
            effect,
            "変わる" | "変わります" | "変わってしまいます" | "切り替わる" | "切り替わります"
        )
    });
    let lost = outcome
        .strip_prefix(['を', 'は'])
        .is_some_and(|effect| matches!(effect, "狙えない" | "狙えません" | "狙えなくなります"));
    (change || lost)
        && [
            "先着できるように",
            "先着できそう",
            "先着しそう",
            "先着を狙え",
            "届きそう",
            "届く可能性",
            "届く見込み",
            "到着を狙え",
            "到着できそう",
        ]
        .iter()
        .any(|cue| {
            before
                .rsplit_once(cue)
                .is_some_and(|(_, tail)| !arrival_event(tail))
        })
}

fn arrival_event(clause: &str) -> bool {
    contains(
        clause,
        &[
            "着いた",
            "着けば",
            "着くと",
            "届けば",
            "届いた",
            "入れば",
            "入った",
        ],
    ) || ["先着", "到着", "ゴール"].iter().any(|event| {
        clause.split(event).skip(1).any(|suffix| {
            ["した", "すれば", "すると", "されると", "された", "されれば"]
                .iter()
                .any(|conjugation| suffix.starts_with(conjugation))
        })
    })
}

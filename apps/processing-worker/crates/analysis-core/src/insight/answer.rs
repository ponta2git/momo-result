//! A response selects a complete, locally bound decision. It cannot introduce
//! independent prose, numbers, evidence links, subjects or action rationales.
use super::{EvidenceUse, Metric, Prepared, Reading, Rejection, Source, knowledge};
use serde_json::{Value, json};

mod decision;

pub(super) fn schema(choices: &Value, hold: bool) -> Value {
    let formats = if hold {
        json!(["single"])
    } else {
        json!(["single", "branch", "tradeoff", "list"])
    };
    json!({"type":"object","additionalProperties":false,"required":["ref","presentation"],
        "properties":{"ref":{"type":"string","enum":choices},
        "presentation":{"type":"string","enum":formats}}})
}

const fn invalid(field: &'static str, code: &'static str) -> Rejection {
    Rejection { field, code }
}

fn paired(id: &str) -> bool {
    id.starts_with(['X', 'Y', 'Z'])
}

// Keep the follow-up test on the exact same population and split. In
// particular, finishing ahead of one opponent is not the podium split.
fn follow_up(id: &str, source: &Source) -> String {
    let games = match id {
        "H1" => "物件収益が上位だった試合",
        "H2" | "N-S" => "目的地に着かなかった試合",
        "H3" => "本人の総資産が低かった試合",
        "H4" => "同じ番手の試合",
        "H5" => "銀次の被害があった試合",
        "H6" => "下位で終えた次の試合",
        "H7" => "目的地に着いた試合",
        "H8" => "銀次の被害かマイナス駅への停車があった試合",
        _ => "選択範囲の全試合",
    };
    let groups = if id == "H1" {
        "優勝したときと優勝を逃したとき"
    } else {
        "入賞したときと下位のとき"
    };
    let reason = source.input.get("reason").and_then(Value::as_str);
    let Some(metric) = source.metric else {
        return match reason {
            Some("undefined") => {
                "次の開催後は、番手別の平均順位から、最も苦戦した番手を一つに絞れるか確かめます。"
                    .into()
            }
            Some("excluded") => {
                let outcome = if id == "H1" {
                    "優勝率"
                } else {
                    "平均順位"
                };
                format!(
                    "次の開催後は、{games}と選択範囲全体で本人の{outcome}を比べます。{groups}で違いの出る指標があるかも見直します。"
                )
            }
            _ => format!("次の開催後は、{games}のうち、{groups}がそれぞれ何戦あるか数えます。"),
        };
    };
    let measure = metric.label();
    let paired = paired(id);
    let review = match reason {
        Some("slice") => "同じ内訳でも比べ、全体と結果が食い違う間は判断を保留します。",
        Some("within" | "no_event") => "両方の試合がある開催に絞っても、同じ結果が続くかを見ます。",
        Some("omit") => "開催を一つずつ外しても、同じ結果になるか確かめます。",
        Some("attribution") if paired => {
            "同じ内訳でも、本人と相手のどちらの平均が大きく変わるか見ます。"
        }
        Some("opponent") if paired => {
            "本人の平均の違いが相手と同じか、それより小さい間は判断を保留します。"
        }
        Some("action") if paired => "本人の平均のほうが大きく変わるかも確かめます。",
        Some("small" | "missing") => "まず両方の試合が増えたかを見ます。",
        _ => "",
    };
    let mut check = if paired {
        format!(
            "次の開催後も、同じ相手より最終順位が上の試合と下の試合に分け、{measure}の平均を本人と相手で別々に比べます。"
        )
    } else {
        format!("次の開催後は、{games}を対象に、{groups}で{measure}の平均を比べます。")
    };
    check.push_str(review);
    if matches!(metric, Metric::Shop | Metric::Minus) && source.usage == EvidenceUse::Action {
        check.push_str(match id {
            "H2" | "N-S" => "到着した試合でも同じように停車回数を比べます。",
            "H7" => "到着しなかった試合でも同じように停車回数を比べます。",
            _ if paired && metric == Metric::Minus => "本人の到着の有無で分けても、同じ相手より上位のときに本人の停車回数が少ないかを見ます。",
            _ if paired => "本人の到着の有無で分けても、同じ相手より上位のときに本人の停車回数が多いかを見ます。",
            _ => "到着の有無でさらに分け、それぞれで同じように停車回数を比べます。",
        });
    }
    check
}

pub(super) fn validate(prepared: &Prepared, raw: &Value) -> Result<Reading, Rejection> {
    let fields = raw.as_object().ok_or_else(|| invalid("answer", "shape"))?;
    if fields
        .keys()
        .any(|key| !matches!(key.as_str(), "ref" | "presentation"))
    {
        return Err(invalid("answer", "shape"));
    }
    let candidate = fields
        .get("ref")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("ref", "shape"))?;
    let (id, plan) = candidate
        .split_once('/')
        .map_or((candidate, None), |(id, k)| (id, Some(k)));
    let source = prepared
        .sources
        .get(id)
        .ok_or_else(|| invalid("ref", "unknown_reference"))?;
    if !prepared.choices.iter().any(|key| key == id) {
        return Err(invalid("ref", "insufficient_evidence"));
    }
    let hold = source.usage != EvidenceUse::Action;
    if prepared.request.input.get("hold") != Some(&Value::Bool(hold)) {
        return Err(invalid("ref", "inconsistent_decision"));
    }
    // A layout-only error can fall back to a list of already checked actions.
    // A hold has no actions and must never masquerade as a proposal.
    let hint = match fields.get("presentation") {
        None | Some(Value::Null) => "list",
        Some(Value::String(s))
            if s.len() <= 32
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')) =>
        {
            s.as_str()
        }
        _ => return Err(invalid("presentation", "shape")),
    };
    let check = follow_up(id, source);
    let answer = if hold {
        if prepared.request.input.get("choices") != Some(&json!(prepared.choices))
            || prepared.request.input.get("knowledge") != Some(&Value::Null)
        {
            return Err(invalid("ref", "inconsistent_decision"));
        }
        if hint != "single" || plan.is_some() {
            return Err(invalid("presentation", "invalid_hold"));
        }
        let message = format!(
            "今回は提案の条件を満たす指標がありません。{}",
            source.statement
        );
        json!({"status":"hold","hold":message,"holdRefs":[id],"check":check})
    } else {
        let metric = source
            .metric
            .ok_or_else(|| invalid("ref", "missing_metric"))?;
        let key = plan.ok_or_else(|| invalid("ref", "missing_decision"))?;
        let guide = knowledge::selected(prepared, id, key, metric)
            .ok_or_else(|| invalid("ref", "missing_knowledge"))?;
        let other_metrics = prepared
            .sources
            .values()
            .any(|s| s.usage == EvidenceUse::Action && s.metric != Some(metric));
        decision::proposal(metric, guide, id, source, hint, &check, other_metrics)
    };
    let body = if hold { "hold" } else { "observation" };
    if answer
        .get(body)
        .and_then(Value::as_str)
        .is_none_or(|s| s.len() > super::MAX_TEXT_BYTES)
    {
        return Err(invalid(body, "length"));
    }
    Ok(Reading {
        answer,
        citations: vec![source.citation.clone()],
    })
}

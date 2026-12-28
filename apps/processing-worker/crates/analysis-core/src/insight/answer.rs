//! A response selects a complete, locally bound decision. It cannot introduce
//! independent prose, numbers, evidence links, subjects or action rationales.
use super::{EvidenceUse, Metric, Prepared, Reading, Rejection};
use serde_json::{Value, json};

mod decision;

pub(super) fn schema(choices: &[String], hold: bool) -> Value {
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

// Keep the follow-up test on the exact same population and split. In
// particular, finishing ahead of one opponent is not the podium split.
fn follow_up(id: &str, metric: Option<Metric>) -> String {
    let Some(metric) = metric else {
        return "次の開催後に、この条件に当てはまる試合の順位の内訳をもう一度確かめます。".into();
    };
    let measure = metric.label();
    if id.starts_with(['X', 'Y', 'Z']) {
        return format!(
            "次の開催後も、同じ相手より上位の試合と下位の試合に分け、{measure}の平均が本人と相手でどう違うか比べます。"
        );
    }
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
    let mut check = format!("次の開催後は、{games}を対象に、{groups}で{measure}の平均を比べます。");
    if matches!(id, "P-S" | "N-S") {
        check
            .push_str("到着した試合も含めて、売り場への停車の有無と優勝・下位の割合も確認します。");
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
    let id = fields
        .get("ref")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("ref", "shape"))?;
    let source = prepared
        .sources
        .get(id)
        .ok_or_else(|| invalid("ref", "unknown_reference"))?;
    if !prepared.choices.iter().any(|key| key == id) {
        return Err(invalid("ref", "insufficient_evidence"));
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
    let check = follow_up(id, source.metric);
    let answer = if source.usage == EvidenceUse::Action {
        let metric = source
            .metric
            .ok_or_else(|| invalid("ref", "missing_metric"))?;
        decision::proposal(metric, id, &source.statement, hint, &check)
    } else {
        if hint != "single" {
            return Err(invalid("presentation", "invalid_hold"));
        }
        json!({"status":"hold","hold":source.statement,"holdRefs":[id],"check":check})
    };
    Ok(Reading {
        answer,
        citations: vec![source.citation.clone()],
    })
}

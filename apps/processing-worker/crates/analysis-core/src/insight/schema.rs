//! Closed structured generation format. Root is an object, unions occur only
//! at the decision, and every property of every variant is required.

use serde_json::{Map, Value, json};

fn object(texts: &[&str], children: &[(&str, Value)]) -> Value {
    let fields = texts
        .iter()
        .map(|name| (String::from(*name), json!({"type":"string"})))
        .chain(
            children
                .iter()
                .map(|(name, value)| (String::from(*name), value.clone())),
        )
        .collect::<Map<_, _>>();
    json!({"type":"object", "additionalProperties":false, "required":fields.keys().collect::<Vec<_>>(), "properties":fields})
}

fn choices(values: &[&str]) -> Value {
    json!({"type":"string","enum":values})
}

fn array(item: &Value) -> Value {
    json!({"type":"array","items":item})
}

pub(super) fn answer() -> Value {
    let refs = array(&json!({"type":"string"}));
    let review = object(
        &["condition", "judgment", "caveat"],
        &[
            ("verdict", choices(&["支持", "条件付き", "保留"])),
            ("refs", refs.clone()),
        ],
    );
    let action = object(
        &[
            "when",
            "goal",
            "choose",
            "benefit",
            "concession",
            "watch",
            "switch",
            "basis",
            "far",
            "after",
        ],
        &[("refs", refs.clone())],
    );
    let proposal = object(
        &[
            "headline",
            "observation",
            "mechanism",
            "reasoning",
            "alternative",
            "question",
            "check",
            "limitations",
        ],
        &[
            ("status", choices(&["proposal"])),
            (
                "presentation",
                choices(&["single", "branch", "tradeoff", "list"]),
            ),
            ("evidence", refs.clone()),
            ("actions", array(&action)),
        ],
    );
    let hold = object(
        &["hold", "check"],
        &[("status", choices(&["hold"])), ("holdRefs", refs)],
    );
    object(
        &[],
        &[
            ("reviews", array(&review)),
            ("answer", json!({"anyOf":[proposal,hold]})),
        ],
    )
}

/// The complete vocabulary used above. Unknown schema keywords are not
/// generated. Content and reference constraints belong to the domain pass.
pub(super) fn matches(schema: &Value, value: &Value) -> bool {
    if let Some(variants) = schema.get("anyOf").and_then(Value::as_array) {
        return variants.iter().any(|v| matches(v, value));
    }
    match schema.get("type").and_then(Value::as_str) {
        Some("object") => {
            let (Some(fields), Some(obj)) = (
                schema.get("properties").and_then(Value::as_object),
                value.as_object(),
            ) else {
                return false;
            };
            fields.len() == obj.len()
                && fields
                    .iter()
                    .all(|(key, sub)| obj.get(key).is_some_and(|v| matches(sub, v)))
        }
        Some("array") => schema.get("items").is_some_and(|item| {
            value
                .as_array()
                .is_some_and(|arr| arr.iter().all(|v| matches(item, v)))
        }),
        Some("string") => {
            value.is_string()
                && schema
                    .get("enum")
                    .is_none_or(|e| e.as_array().is_some_and(|arr| arr.contains(value)))
        }
        _ => false,
    }
}

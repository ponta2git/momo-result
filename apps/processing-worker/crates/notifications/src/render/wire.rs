use serde::{Deserialize, Deserializer, de::Error};

pub(super) fn decimal(value: &str) -> bool {
    !value.is_empty()
        && (value.len() == 1 || !value.starts_with('0'))
        && value.bytes().all(|b| b.is_ascii_digit())
        && value.parse::<i64>().is_ok()
}

pub(super) fn id(value: &str) -> bool {
    !value.is_empty() && value.encode_utf16().nth(200).is_none()
}

/// A nullable wire field must still be present. Derive's default for Option also accepts absence.
pub(super) fn nullable<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}

/// JS safe, nonnegative integers include JSON numbers written with a decimal or exponent.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub(super) struct Uint(pub(super) u64);

impl<'de> Deserialize<'de> for Uint {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        const MAX_SAFE: u64 = 9_007_199_254_740_991;
        let number = serde_json::Number::deserialize(deserializer)?;
        let integer = number.as_u64().or_else(|| {
            // A decimal-spelled integer in stored JSONB has the same JS numeric identity.
            number.as_f64().and_then(|f| {
                if f == 0.0 {
                    Some(0)
                } else {
                    f.to_string().parse().ok()
                }
            })
        });
        integer
            .filter(|n| *n <= MAX_SAFE)
            .map(Self)
            .ok_or_else(|| D::Error::custom("expected a safe nonnegative integer"))
    }
}

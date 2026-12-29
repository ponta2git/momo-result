//! Use the same spelling rules for roster uniqueness and every reference
//! to a player. Keep the original names for the model and for readers.
use std::collections::BTreeSet;

use super::{PrepareError, Target};

fn fold(value: &str) -> String {
    value
        .chars()
        .filter(|c| {
            !c.is_whitespace() && !matches!(c, '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}')
        })
        .map(|c| match c {
            '！'..='～' => char::from_u32(u32::from(c) - 0xfee0).unwrap_or(c),
            _ => c,
        })
        .collect()
}

pub(super) fn check(target: &Target) -> Result<(), PrepareError> {
    let labels = target
        .names
        .values()
        .map(|s| fold(s))
        .collect::<BTreeSet<_>>();
    if target.names.len() != 4
        || !target.names.contains_key(&target.subject)
        || labels.len() != 4
        || labels.contains("")
    {
        return Err(PrepareError::Scope);
    }
    Ok(())
}

impl Target {
    // These aliases also identify the peer columns and tied revenue leaders.
    pub(super) fn opponents(&self) -> impl Iterator<Item = (&'static str, &str, &str)> {
        self.names
            .iter()
            .filter(|(id, _)| **id != self.subject)
            .zip(["X", "Y", "Z"])
            .map(|((id, display), alias)| (alias, id.as_str(), display.as_str()))
    }
}

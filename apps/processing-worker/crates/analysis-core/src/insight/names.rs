//! Use the same spelling rules for roster uniqueness and every reference
//! to a player. Keep the original names for the model and for readers.
use std::collections::BTreeSet;

use super::{PrepareError, Target};

pub(super) fn fold(value: &str) -> String {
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

pub(super) struct DisplayNames {
    subject: String,
    opponents: BTreeSet<String>,
}

impl DisplayNames {
    pub(super) fn new(target: &Target) -> Result<Self, PrepareError> {
        if target.names.len() != 4 {
            return Err(PrepareError::Scope);
        }
        let mut opponents = target
            .names
            .values()
            .map(|s| fold(s))
            .collect::<BTreeSet<_>>();
        if opponents.len() != 4 || opponents.contains("") {
            return Err(PrepareError::Scope);
        }
        let display = target
            .names
            .get(&target.subject)
            .ok_or(PrepareError::Scope)?;
        let subject = fold(display);
        opponents.remove(&subject);
        Ok(Self { subject, opponents })
    }

    // Consume the longest matching name, including the subject, so a shorter
    // opponent name cannot be cited for part of another player's name.
    pub(super) fn opponents_in<'a>(
        &'a self,
        words: &'a str,
    ) -> impl Iterator<Item = (usize, &'a str)> {
        let mut end = 0;
        words.char_indices().filter_map(move |(start, _)| {
            if start < end {
                return None;
            }
            let tail = words.get(start..)?;
            let name = self
                .opponents
                .iter()
                .chain([&self.subject])
                .filter(|name| tail.starts_with(name.as_str()))
                .max_by_key(|name| name.len())?;
            end = start + name.len();
            (name != &self.subject).then_some((start, name.as_str()))
        })
    }
}

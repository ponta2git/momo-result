const MAXIMUM_HINT_TEXT_CHARACTERS: usize = 64;
const MAXIMUM_KNOWN_PLAYERS: usize = 4;
const MAXIMUM_MEMBER_ID_CHARACTERS: usize = 128;
const MAXIMUM_ALIASES_PER_PLAYER: usize = 8;
const MAXIMUM_COMPUTER_ALIASES: usize = 8;

/// Media types accepted by the OCR object-store adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OcrMediaType {
    Png,
    Jpeg,
    Webp,
}

impl OcrMediaType {
    #[must_use]
    pub fn parse_wire(value: &str) -> Option<Self> {
        [Self::Png, Self::Jpeg, Self::Webp]
            .into_iter()
            .find(|media_type| media_type.wire() == value)
    }

    #[must_use]
    pub const fn wire(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
        }
    }
}

/// Closed set of OCR screen-specific parsers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RequestedScreenType {
    TotalAssets,
    Revenue,
    IncidentLog,
}

impl RequestedScreenType {
    pub const ALL: [Self; 3] = [Self::TotalAssets, Self::Revenue, Self::IncidentLog];

    #[must_use]
    pub fn parse_wire(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|screen| screen.wire() == value)
    }

    #[must_use]
    pub const fn wire(self) -> &'static str {
        match self {
            Self::TotalAssets => "total_assets",
            Self::Revenue => "revenue",
            Self::IncidentLog => "incident_log",
        }
    }

    /// Parser profile that a successful result for this screen must identify.
    ///
    /// The isolated child emits this identifier and the parent uses the same capability-owned
    /// mapping when it validates an untrusted success candidate.
    #[must_use]
    pub const fn expected_profile_id(self) -> &'static str {
        match self {
            Self::TotalAssets => "full-hd-total-assets-v1",
            Self::Revenue => "full-hd-revenue-v1",
            Self::IncidentLog => "full-hd-incident-log-v1",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct PlayerAliasHint {
    member_id: String,
    aliases: Vec<String>,
}

impl PlayerAliasHint {
    #[must_use]
    pub(crate) fn member_id(&self) -> &str {
        &self.member_id
    }

    #[must_use]
    pub(crate) fn aliases(&self) -> &[String] {
        &self.aliases
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct OcrHints {
    game_title: Option<String>,
    layout_family: Option<String>,
    #[serde(default)]
    known_player_aliases: Vec<PlayerAliasHint>,
    #[serde(default)]
    computer_player_aliases: Vec<String>,
}

impl OcrHints {
    /// Creates otherwise empty hints for a caller that already selected a known layout.
    #[must_use]
    pub fn for_layout_family(layout_family: Option<crate::LayoutFamily>) -> Self {
        Self {
            layout_family: layout_family.map(|family| String::from(family.wire())),
            ..Self::default()
        }
    }

    pub(crate) fn layout_family(&self) -> Result<Option<crate::layout_family::LayoutFamily>, ()> {
        self.layout_family
            .as_deref()
            .map(|value| crate::layout_family::LayoutFamily::from_legacy(value).ok_or(()))
            .transpose()
    }

    #[must_use]
    pub(crate) fn known_player_aliases(&self) -> &[PlayerAliasHint] {
        &self.known_player_aliases
    }

    pub(crate) fn computer_player_aliases(&self) -> impl Iterator<Item = &str> {
        self.computer_player_aliases
            .iter()
            .map(String::as_str)
            .chain(
                (self.computer_player_aliases.is_empty()
                    && self.layout_family() == Ok(Some(crate::layout_family::LayoutFamily::Reiwa)))
                .then_some("さくま"),
            )
    }

    /// Validates bounded hint values after transport decoding.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        self.game_title.as_deref().is_none_or(valid_hint_text)
            && self.layout_family.as_deref().is_none_or(valid_hint_text)
            && self.layout_family().is_ok()
            && self.known_player_aliases.len() <= MAXIMUM_KNOWN_PLAYERS
            && self.known_player_aliases.iter().all(|hint| {
                valid_bounded_text(&hint.member_id, MAXIMUM_MEMBER_ID_CHARACTERS)
                    && !hint.aliases.is_empty()
                    && hint.aliases.len() <= MAXIMUM_ALIASES_PER_PLAYER
                    && hint.aliases.iter().all(|alias| valid_hint_text(alias))
            })
            && self.computer_player_aliases.len() <= MAXIMUM_COMPUTER_ALIASES
            && self
                .computer_player_aliases
                .iter()
                .all(|alias| valid_hint_text(alias))
    }
}

/// Accepted job input after its persisted snapshot has been decoded and validated.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OcrJobInput {
    job_id: String,
    draft_id: String,
    source_image_id: String,
    image_object_key: String,
    sha256: String,
    byte_length: u64,
    media_type: OcrMediaType,
    requested_screen_type: RequestedScreenType,
    hints: OcrHints,
}

impl OcrJobInput {
    #[must_use]
    #[expect(
        clippy::too_many_arguments,
        reason = "the persistence adapter passes every execution-relevant field of the closed OCR input contract"
    )]
    pub const fn new(
        job_id: String,
        draft_id: String,
        source_image_id: String,
        image_object_key: String,
        sha256: String,
        byte_length: u64,
        media_type: OcrMediaType,
        requested_screen_type: RequestedScreenType,
        hints: OcrHints,
    ) -> Self {
        Self {
            job_id,
            draft_id,
            source_image_id,
            image_object_key,
            sha256,
            byte_length,
            media_type,
            requested_screen_type,
            hints,
        }
    }

    #[must_use]
    pub fn job_id(&self) -> &str {
        &self.job_id
    }

    #[must_use]
    pub fn draft_id(&self) -> &str {
        &self.draft_id
    }

    #[must_use]
    pub fn source_image_id(&self) -> &str {
        &self.source_image_id
    }

    #[must_use]
    pub fn image_object_key(&self) -> &str {
        &self.image_object_key
    }

    #[must_use]
    pub fn sha256(&self) -> &str {
        &self.sha256
    }

    #[must_use]
    pub const fn byte_length(&self) -> u64 {
        self.byte_length
    }

    #[must_use]
    pub const fn media_type(&self) -> OcrMediaType {
        self.media_type
    }

    #[must_use]
    pub const fn requested_screen_type(&self) -> RequestedScreenType {
        self.requested_screen_type
    }

    #[must_use]
    pub const fn hints(&self) -> &OcrHints {
        &self.hints
    }
}

fn valid_hint_text(value: &str) -> bool {
    valid_bounded_text(value, MAXIMUM_HINT_TEXT_CHARACTERS)
}

fn valid_bounded_text(value: &str, maximum_characters: usize) -> bool {
    !value.is_empty() && value.chars().count() <= maximum_characters
}

#[cfg(test)]
mod tests {
    use super::OcrHints;

    #[test]
    fn computer_player_defaults_belong_to_recognition_and_preserve_explicit_aliases() {
        for (layout, supplied, expected) in [
            ("reiwa", vec![], vec!["さくま"]),
            (" MOMOTETSU_REIWA ", vec![], vec!["さくま"]),
            ("world", vec![], vec![]),
            ("momotetsu_2", vec![], vec![]),
            ("reiwa", vec!["えんま"], vec!["えんま"]),
            ("reiwa", vec!["さくま"], vec!["さくま"]),
        ] {
            let hints = OcrHints {
                layout_family: Some(String::from(layout)),
                computer_player_aliases: supplied.into_iter().map(String::from).collect(),
                ..OcrHints::default()
            };
            assert_eq!(
                hints.computer_player_aliases().collect::<Vec<_>>(),
                expected
            );
        }
    }
}

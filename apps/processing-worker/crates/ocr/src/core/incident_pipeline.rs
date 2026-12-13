use std::collections::BTreeMap;

use image::{DynamicImage, GrayImage};
use serde_json::json;

use crate::{LayoutFamily, RequestedScreenType};

use super::{
    CountRecognition, OcrField, OcrWarning, PARSED_STATUS, PlayerDraft, PsmAttempt,
    RecognitionPort, Rect, WarningCode, crop,
    incident::{is_pure_pipe_noise, parse_count, select_count_recognition, vote_count},
    pipeline::{CoreOcrError, ParsedScreen},
    player_order::PlayerOrderDetection,
    preprocess::{prepare_count_cell, prepare_digit_count_cells, prepare_fallback_count_cells},
    recognition::{PageSegmentationMode, RecognitionLanguage, recognize_gray},
    scale_profile_rect,
};

pub(crate) const GINJI: &str = "スリの銀次";
pub(crate) const INCIDENT_NAMES: [&str; 6] = [
    "目的地",
    "プラス駅",
    "マイナス駅",
    "カード駅",
    "カード売り場",
    GINJI,
];
pub(crate) const GAME_TURNS: u32 = 12;
pub(crate) const MAXIMUM_PLAUSIBLE_STATION_TOTAL: u32 = 14;
pub(crate) const MAXIMUM_PLAUSIBLE_GINJI_TOTAL: u32 = 2;
const CELL_XS: [u32; 4] = [878, 1148, 1418, 1680];
const DEFAULT_YS: [u32; 6] = [330, 420, 510, 600, 690, 780];
const COMPACT_YS: [u32; 6] = [360, 450, 540, 630, 720, 810];

#[derive(Clone, Copy)]
struct IncidentProfile {
    id: &'static str,
    ys: [u32; INCIDENT_NAMES.len()],
    width: u32,
}

const DEFAULT_PROFILE: IncidentProfile = IncidentProfile {
    id: "full-hd-incident-log-v1",
    ys: DEFAULT_YS,
    width: 98,
};
const COMPACT_PROFILE: IncidentProfile = IncidentProfile {
    id: "full-hd-incident-log-compact-v1",
    ys: COMPACT_YS,
    width: 88,
};

struct IncidentAttempt {
    profile: IncidentProfile,
    player_counts: [BTreeMap<String, OcrField<u32>>; CELL_XS.len()],
    warnings: Vec<OcrWarning>,
    missing_count: usize,
}

pub(super) fn parse(
    image: &DynamicImage,
    layout_family_hint: Option<LayoutFamily>,
    player_order: &PlayerOrderDetection,
    recognition: &mut dyn RecognitionPort,
) -> Result<ParsedScreen, CoreOcrError> {
    let (first, rest) = selected_profiles(layout_family_hint)
        .split_first()
        .ok_or(CoreOcrError::Parser)?;
    let mut selected = parse_profile(image, *first, recognition)?;
    for &profile in rest {
        if selected.missing_count == 0 {
            break;
        }
        let alternative = parse_profile(image, profile, recognition)?;
        if alternative.missing_count < selected.missing_count {
            selected = alternative;
        }
    }
    build_result(selected, player_order)
}

fn parse_profile(
    image: &DynamicImage,
    profile: IncidentProfile,
    recognition: &mut dyn RecognitionPort,
) -> Result<IncidentAttempt, CoreOcrError> {
    let mut player_counts = std::array::from_fn(|_| BTreeMap::new());
    let mut warnings = Vec::new();
    let mut missing_count = 0_usize;
    for (incident_name, y) in INCIDENT_NAMES.into_iter().zip(profile.ys) {
        for (player_index, (x, counts)) in CELL_XS.into_iter().zip(&mut player_counts).enumerate() {
            let rect = scale_profile_rect(
                Rect {
                    x,
                    y,
                    width: profile.width,
                    height: 75,
                },
                image.width(),
                image.height(),
            )?;
            let cell = crop(image, rect)?;
            let recognized = recognize_cell(&cell, incident_name, recognition)?;
            if recognized.count.is_none() {
                missing_count = missing_count.saturating_add(1);
                warnings.push(OcrWarning::warning(
                    WarningCode::MissingIncidentCount,
                    format!(
                        "Could not read {incident_name} count for player column {}.",
                        player_index.saturating_add(1)
                    ),
                    Some(format!(
                        "players[{player_index}].incidents[{incident_name:?}]"
                    )),
                ));
            }
            counts.insert(
                String::from(incident_name),
                OcrField::observed(recognized.count, recognized.raw_text, recognized.confidence),
            );
        }
    }
    Ok(IncidentAttempt {
        profile,
        player_counts,
        warnings,
        missing_count,
    })
}

fn recognize_cell(
    image: &DynamicImage,
    incident_name: &str,
    recognition: &mut dyn RecognitionPort,
) -> Result<CountRecognition, CoreOcrError> {
    let primary = recognize_count_variant(&prepare_count_cell(image), recognition)?;
    let mut fallbacks = Vec::with_capacity(4);
    for fallback in prepare_fallback_count_cells(image) {
        fallbacks.push(recognize_count_variant(&fallback, recognition)?);
    }
    let maximum = if incident_name == GINJI {
        MAXIMUM_PLAUSIBLE_GINJI_TOTAL
    } else {
        GAME_TURNS
    };
    // Even an implausible reading participates in recovery. Crop again only on a total miss.
    if primary.count.is_none() && fallbacks.iter().all(|attempt| attempt.count.is_none()) {
        for digit_only in prepare_digit_count_cells(image) {
            fallbacks.push(recognize_count_variant(&digit_only, recognition)?);
        }
    }
    Ok(select_count_recognition(&primary, &fallbacks, maximum))
}

fn recognize_count_variant(
    image: &GrayImage,
    recognition: &mut dyn RecognitionPort,
) -> Result<CountRecognition, CoreOcrError> {
    let mut attempt = |segmentation| -> Result<PsmAttempt, CoreOcrError> {
        let recognized = recognize_gray(
            recognition,
            image,
            RecognitionLanguage::IncidentDigits,
            segmentation,
        )?;
        let count = parse_count(&recognized.text).filter(|_| {
            !is_pure_pipe_noise(&recognized.text) || recognized.confidence.unwrap_or(0.0) >= 0.6
        });
        Ok(PsmAttempt {
            text: recognized.text,
            count,
            confidence: recognized.confidence,
        })
    };
    let attempts = [
        attempt(PageSegmentationMode::SingleChar)?,
        attempt(PageSegmentationMode::RawLine)?,
    ];
    let (count, confidence) = vote_count(&attempts);
    let [first, second] = attempts;
    let mut raw_text = first.text;
    if raw_text.is_empty() {
        raw_text = second.text;
    } else if !second.text.is_empty() && second.text != raw_text {
        raw_text.push_str(" | ");
        raw_text.push_str(&second.text);
    }
    Ok(CountRecognition {
        raw_text,
        count,
        confidence,
    })
}

fn build_result(
    mut selected: IncidentAttempt,
    player_order: &PlayerOrderDetection,
) -> Result<ParsedScreen, CoreOcrError> {
    selected
        .warnings
        .extend(plausibility_warnings(&selected.player_counts));
    let mut players = Vec::with_capacity(selected.player_counts.len());
    let mut payload_rows = Vec::with_capacity(selected.player_counts.len());
    for (player_index, counts) in selected.player_counts.into_iter().enumerate() {
        let mut player = PlayerDraft::empty();
        player.incidents = counts;
        if let Some(slot) = player_order.slots.get(player_index) {
            player.play_order = OcrField::recognized(
                slot.play_order,
                slot.expected_color,
                Some(slot.color_confidence),
            );
            if let Some(name) = slot.raw_player_name.as_deref() {
                player.raw_player_name =
                    OcrField::recognized(String::from(name), name, slot.name_confidence);
            }
        }
        let row_prefix = format!("players[{player_index}].");
        let row_warning_codes: Vec<_> = selected
            .warnings
            .iter()
            .filter(|warning| {
                warning
                    .field_path()
                    .is_some_and(|path| path.starts_with(&row_prefix))
            })
            .map(OcrWarning::code)
            .collect();
        let count_values: BTreeMap<&str, Option<u32>> = INCIDENT_NAMES
            .iter()
            .copied()
            .map(|name| {
                let value = player.incidents.get(name).and_then(|field| field.value);
                (name, value)
            })
            .collect();
        payload_rows.push(json!({
            "raw_player_name": null,
            "counts": count_values,
            "confidence": null,
            "warnings": row_warning_codes,
        }));
        players.push(player);
    }
    let player_order_json =
        serde_json::to_value(player_order).map_err(|_error| CoreOcrError::Parser)?;
    Ok(ParsedScreen {
        players,
        category_payload: json!({
            "status": PARSED_STATUS,
            "parser": RequestedScreenType::IncidentLog.wire(),
            "layout_profile_id": selected.profile.id,
            "incident_names": INCIDENT_NAMES,
            "rows": payload_rows,
            "player_order": player_order_json,
            "include_raw_text": false,
        }),
        warnings: selected.warnings,
    })
}

fn plausibility_warnings(player_counts: &[BTreeMap<String, OcrField<u32>>]) -> Vec<OcrWarning> {
    let mut warnings = Vec::new();
    let mut ginji_total = 0_u32;
    for (player_index, counts) in player_counts.iter().enumerate() {
        let mut station_total = 0_u32;
        for (incident_name, field) in counts {
            let value = field.value.unwrap_or(0);
            if incident_name == GINJI {
                ginji_total = ginji_total.saturating_add(value);
                continue;
            }
            station_total = station_total.saturating_add(value);
            if value > GAME_TURNS {
                warnings.push(OcrWarning::warning(
                    WarningCode::SuspiciousIncidentCount,
                    format!(
                        "{incident_name} count for player column {} is {value}, which is high for a {GAME_TURNS}-turn game.",
                        player_index.saturating_add(1)
                    ),
                    Some(format!(
                        "players[{player_index}].incidents[{incident_name:?}]"
                    )),
                ));
            }
        }
        if station_total > MAXIMUM_PLAUSIBLE_STATION_TOTAL {
            warnings.push(OcrWarning::warning(
                WarningCode::SuspiciousIncidentCount,
                format!(
                    "Incident station-stop total for player column {} is {station_total}, which is high for a {GAME_TURNS}-turn game.",
                    player_index.saturating_add(1)
                ),
                Some(format!("players[{player_index}].incidents")),
            ));
        }
    }
    if ginji_total > MAXIMUM_PLAUSIBLE_GINJI_TOTAL {
        warnings.push(OcrWarning::warning(
            WarningCode::SuspiciousIncidentCount,
            format!(
                "{GINJI} total is {ginji_total}, which is high for one {GAME_TURNS}-turn game."
            ),
            Some(ginji_total_path()),
        ));
    }
    warnings
}

pub(crate) fn ginji_total_path() -> String {
    format!("players[].incidents['{GINJI}']")
}

pub(crate) fn accepts_profile(layout_family_hint: Option<LayoutFamily>, id: &str) -> bool {
    selected_profiles(layout_family_hint)
        .iter()
        .any(|profile| profile.id == id)
}

const fn selected_profiles(layout_family_hint: Option<LayoutFamily>) -> &'static [IncidentProfile] {
    match layout_family_hint {
        Some(LayoutFamily::World) => &[DEFAULT_PROFILE],
        Some(LayoutFamily::Momotetsu2 | LayoutFamily::Reiwa) => &[COMPACT_PROFILE],
        None => &[DEFAULT_PROFILE, COMPACT_PROFILE],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{RecognitionError, RecognitionFrame, RecognizedText};

    struct CellReader {
        calls: usize,
        readings: &'static [&'static str],
    }

    impl RecognitionPort for CellReader {
        fn initialize(&mut self) -> Result<(), RecognitionError> {
            Ok(())
        }

        fn recognize(
            &mut self,
            _frame: RecognitionFrame<'_>,
            language: RecognitionLanguage,
            mode: PageSegmentationMode,
        ) -> Result<RecognizedText, RecognitionError> {
            let expected = if self.calls.is_multiple_of(2) {
                PageSegmentationMode::SingleChar
            } else {
                PageSegmentationMode::RawLine
            };
            if language != RecognitionLanguage::IncidentDigits || mode != expected {
                return Err(RecognitionError::RecognitionFailed);
            }
            self.calls += 1;
            let (text, rest) = self
                .readings
                .split_first()
                .ok_or(RecognitionError::RecognitionFailed)?;
            self.readings = rest;
            Ok(RecognizedText::new(text, Some(0.5)))
        }
    }

    #[test]
    fn digit_crop_runs_only_after_all_three_variants_miss() {
        let image = DynamicImage::new_luma8(88, 75);
        let mut reader = CellReader {
            calls: 0,
            readings: &["9", "9", "", "", "", ""],
        };
        let overread = recognize_cell(&image, GINJI, &mut reader);
        assert!(overread.is_ok_and(|result| result.count == Some(9) && result.raw_text == "9"));
        assert_eq!(reader.calls, 6);

        reader = CellReader {
            calls: 0,
            readings: &["|", "", "", "", "", "", "2", "2", "2", ""],
        };
        let recovered = recognize_cell(&image, GINJI, &mut reader);
        assert!(
            recovered.is_ok_and(|result| result.count == Some(2) && result.raw_text == "| | 2")
        );
        assert_eq!(reader.calls, 10);
    }

    #[test]
    fn failed_second_segmentation_aborts_even_with_a_readable_first_digit() {
        let mut reader = CellReader {
            calls: 0,
            readings: &["1"],
        };
        let result = recognize_cell(&DynamicImage::new_luma8(88, 75), GINJI, &mut reader);
        assert!(matches!(result, Err(CoreOcrError::Parser)));
        assert_eq!(reader.calls, 2);
    }
}

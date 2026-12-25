use std::collections::BTreeMap;

use image::{DynamicImage, GrayImage};
use serde_json::json;

use super::{
    AliasResolver, OcrField, OcrWarning, PARSED_STATUS, PlayerDraft, PlayerIdentity,
    RecognitionPort, RecognizedText, Rect, WarningCode, crop, has_unit_bearing_money_text,
    names_match, parse_money_man_yen, parse_revenue_man_yen,
    pipeline::{CoreOcrError, ParsedScreen},
    player_order::PlayerOrderDetection,
    preprocess::RankedRowVariants,
    recognition::{PageSegmentationMode, RecognitionLanguage, recognize_color, recognize_gray},
    scale_profile_rect,
};
use crate::contract::RequestedScreenType;

const ROWS: [(u8, u32); 4] = [(1, 200), (2, 395), (3, 585), (4, 775)];

#[derive(Clone, Copy)]
enum RowImage<'a> {
    Gray(&'a GrayImage),
    Color(&'a DynamicImage),
}

pub(super) fn parse(
    image: &DynamicImage,
    screen_type: RequestedScreenType,
    aliases: &AliasResolver,
    player_order: &PlayerOrderDetection,
    recognition: &mut dyn RecognitionPort,
) -> Result<ParsedScreen, CoreOcrError> {
    let mut players = Vec::with_capacity(ROWS.len());
    let mut warnings = Vec::new();
    let mut payload_rows = Vec::with_capacity(ROWS.len());
    for (rank, y) in ROWS {
        let rect = scale_profile_rect(
            Rect {
                x: 0,
                y,
                width: super::geometry::PROFILE_WIDTH,
                height: 195,
            },
            image.width(),
            image.height(),
        )?;
        let row_image = crop(image, rect)?;
        let recognized = recognize_row(&row_image, recognition)?;
        let identity = aliases.extract(&recognized.text);
        let amount = match screen_type {
            RequestedScreenType::TotalAssets => parse_money_man_yen(&recognized.text),
            RequestedScreenType::Revenue => parse_revenue_man_yen(&recognized.text),
            RequestedScreenType::IncidentLog => return Err(CoreOcrError::Parser),
        };
        let row_warnings = row_warnings(rank, &identity, amount, screen_type);
        let player = ranked_player(
            rank,
            identity,
            amount,
            recognized.confidence,
            &recognized.text,
            screen_type,
            player_order,
        );
        let warning_codes: Vec<_> = row_warnings.iter().map(OcrWarning::code).collect();
        payload_rows.push(json!({
            "rank": rank,
            "raw_player_name": player.raw_player_name.value,
            "amount_man_yen": amount,
            "confidence": recognized.confidence,
            "warnings": warning_codes,
        }));
        warnings.extend(row_warnings);
        players.push(player);
    }
    if matches!(screen_type, RequestedScreenType::Revenue) {
        warnings.extend(duplicate_member_warnings(&players));
    }
    let parser = screen_type.wire();
    let player_order_json =
        serde_json::to_value(player_order).map_err(|_error| CoreOcrError::Parser)?;
    Ok(ParsedScreen {
        players,
        category_payload: json!({
            "status": PARSED_STATUS,
            "parser": parser,
            "rows": payload_rows,
            "player_order": player_order_json,
            "include_raw_text": false,
        }),
        warnings,
    })
}

fn recognize_row(
    image: &DynamicImage,
    recognition: &mut dyn RecognitionPort,
) -> Result<RecognizedText, CoreOcrError> {
    use PageSegmentationMode::{SingleBlock, SingleLine, SparseText};
    let variants = RankedRowVariants::new(image);
    let standard = variants
        .iter()
        .map(RowImage::Gray)
        .chain(std::iter::once(RowImage::Color(image)))
        .flat_map(|source| [(source, SingleBlock), (source, SingleLine)]);
    let sparse = variants
        .iter()
        .map(|gray| (RowImage::Gray(gray), SparseText));

    let mut snippets = Vec::new();
    let mut confidence = None;
    let mut has_name = false;
    let mut has_money = false;
    for (source, mode) in standard.chain(sparse) {
        let recognized = match source {
            RowImage::Gray(gray) => {
                recognize_gray(recognition, gray, RecognitionLanguage::General, mode)?
            }
            RowImage::Color(color) => {
                recognize_color(recognition, color, RecognitionLanguage::General, mode)?
            }
        };
        // Even empty or repeated readings contribute to the row's maximum confidence.
        confidence = confidence
            .into_iter()
            .chain(recognized.confidence)
            .max_by(f64::total_cmp);
        if recognized.text.is_empty() || snippets.contains(&recognized.text) {
            continue;
        }
        // Neither pattern can cross the separator, but separate snippets can contribute each part.
        has_name |= recognized.text.contains("社長");
        has_money = has_money || has_unit_bearing_money_text(&recognized.text);
        snippets.push(recognized.text);
        if has_name && has_money {
            break;
        }
    }
    Ok(RecognizedText {
        text: snippets.join(" | "),
        confidence,
    })
}

fn ranked_player(
    rank: u8,
    identity: PlayerIdentity,
    amount: Option<i64>,
    confidence: Option<f64>,
    raw_text: &str,
    screen_type: RequestedScreenType,
    player_order: &PlayerOrderDetection,
) -> PlayerDraft {
    let mut player = PlayerDraft::empty();
    player.rank = OcrField::recognized(rank, rank.to_string(), Some(1.0));
    if let Some(name) = identity.display_name {
        player.play_order = matched_play_order(&name, player_order);
        player.raw_player_name = OcrField::recognized(name, raw_text, confidence);
    }
    player.member_id = identity.member_id;
    if let Some(amount) = amount {
        let field = OcrField::recognized(amount, raw_text, confidence);
        match screen_type {
            RequestedScreenType::TotalAssets => player.total_assets_man_yen = field,
            RequestedScreenType::Revenue => player.revenue_man_yen = field,
            RequestedScreenType::IncidentLog => {}
        }
    }
    player
}

fn matched_play_order(name: &str, detection: &PlayerOrderDetection) -> OcrField<u8> {
    detection
        .slots
        .iter()
        .find(|slot| {
            slot.raw_player_name
                .as_deref()
                .is_some_and(|slot_name| names_match(name, slot_name))
        })
        .map_or_else(OcrField::empty, |slot| {
            OcrField::recognized(
                slot.play_order,
                slot.raw_player_name.clone().unwrap_or_default(),
                Some(slot.color_confidence),
            )
        })
}

fn row_warnings(
    rank: u8,
    identity: &PlayerIdentity,
    amount: Option<i64>,
    screen_type: RequestedScreenType,
) -> Vec<OcrWarning> {
    let mut warnings = Vec::new();
    let player_index = rank.saturating_sub(1);
    if identity.display_name.is_none() {
        warnings.push(OcrWarning::warning(
            WarningCode::UnknownPlayerAlias,
            format!("Could not read player name for rank {rank}."),
            Some(format!("players[{player_index}].raw_player_name")),
        ));
    }
    if amount.is_none() {
        let (field_name, message) = match screen_type {
            RequestedScreenType::TotalAssets => (
                "total_assets_man_yen",
                format!("Could not read total assets for rank {rank}."),
            ),
            RequestedScreenType::Revenue => (
                "revenue_man_yen",
                format!("Could not read revenue for rank {rank}."),
            ),
            RequestedScreenType::IncidentLog => return warnings,
        };
        warnings.push(OcrWarning::warning(
            WarningCode::MissingAmount,
            message,
            Some(format!("players[{player_index}].{field_name}")),
        ));
    }
    warnings
}

fn duplicate_member_warnings(players: &[PlayerDraft]) -> Vec<OcrWarning> {
    let mut first_index_by_member = BTreeMap::new();
    let mut warnings = Vec::new();
    for (index, player) in players.iter().enumerate() {
        let Some(member_id) = player.member_id.as_deref() else {
            continue;
        };
        let first = *first_index_by_member.entry(member_id).or_insert(index);
        if first != index {
            warnings.push(OcrWarning::warning(
                WarningCode::DuplicateMemberAlias,
                format!(
                    "Multiple revenue OCR rows resolved to the same member; first row index {first} will be used for review."
                ),
                Some(format!("players[{index}].member_id")),
            ));
        }
    }
    warnings
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{RecognitionError, RecognitionFrame};

    struct RowReader {
        calls: Vec<(i32, PageSegmentationMode)>,
    }

    impl RecognitionPort for RowReader {
        fn initialize(&mut self) -> Result<(), RecognitionError> {
            Ok(())
        }

        fn recognize(
            &mut self,
            frame: RecognitionFrame<'_>,
            language: RecognitionLanguage,
            mode: PageSegmentationMode,
        ) -> Result<RecognizedText, RecognitionError> {
            if language != RecognitionLanguage::General {
                return Err(RecognitionError::RecognitionFailed);
            }
            self.calls.push((frame.bytes_per_pixel(), mode));
            let (text, confidence) = match self.calls.len() {
                1 => ("桃社長", 0.5),
                2 => ("桃社長", 0.95),
                7 => ("12万円", 0.6),
                _ => ("", 0.2),
            };
            Ok(RecognizedText::new(text, Some(confidence)))
        }
    }

    #[test]
    fn row_preserves_attempt_order_and_stops_at_combined_evidence() {
        use PageSegmentationMode::{SingleBlock, SingleLine, SparseText};
        let image = DynamicImage::ImageLuma8(GrayImage::from_pixel(8, 8, image::Luma([255])));
        let mut reader = RowReader { calls: Vec::new() };
        let row = recognize_row(&image, &mut reader);
        assert_eq!(
            reader.calls,
            [
                (1, SingleBlock),
                (1, SingleLine),
                (1, SingleBlock),
                (1, SingleLine),
                (3, SingleBlock),
                (3, SingleLine),
                (1, SparseText),
            ]
        );
        assert_eq!(
            row.as_ref()
                .map(|reading| (reading.text.as_str(), reading.confidence)),
            Ok(("桃社長 | 12万円", Some(0.95)))
        );
    }

    #[test]
    fn duplicate_members_warn_on_each_repeat_in_row_order() {
        let players = [Some("a"), None, Some("a"), Some("a")].map(|id| {
            let mut player = PlayerDraft::empty();
            player.member_id = id.map(String::from);
            player
        });
        let warnings = duplicate_member_warnings(&players);
        assert_eq!(
            warnings
                .iter()
                .filter_map(OcrWarning::field_path)
                .collect::<Vec<_>>(),
            ["players[2].member_id", "players[3].member_id"]
        );
    }
}

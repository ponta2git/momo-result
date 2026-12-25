use std::io::Cursor;

use image::{DynamicImage, ImageDecoder, ImageReader, Limits};
use serde_json::Value as JsonValue;
use thiserror::Error;

use super::{
    DraftPayload, OcrWarning, RecognitionError, RecognitionPort, incident_pipeline, player_order,
    ranked,
};
use crate::{
    contract::{OcrHints, RequestedScreenType},
    result::{OcrAnalysis, OcrFailure},
    source_image::{MAXIMUM_BYTES, MAXIMUM_HEIGHT, MAXIMUM_WIDTH},
};

const MINIMUM_WIDTH: u32 = 640;
const MINIMUM_HEIGHT: u32 = 360;

/// Capability phase whose elapsed time may be observed by the runtime adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OcrPhase {
    Decode,
    InitializeEngine,
    DetectPlayerOrder,
    Parse,
}

/// Notification emitted around a capability phase without feeding runtime state back into logic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OcrPhaseEvent {
    Started(OcrPhase),
    Finished(OcrPhase),
}

#[derive(Clone, Copy, Debug, Error, Eq, PartialEq)]
pub(crate) enum CoreOcrError {
    #[error("OCR image could not be decoded")]
    Decode,
    #[error("OCR image layout is outside the supported FullHD profile")]
    Layout,
    #[error("OCR engine is unavailable")]
    EngineUnavailable,
    #[error("OCR parser failed")]
    Parser,
}

/// Computes one logical OCR result from bounded in-memory bytes and a native recognition port.
///
/// The observer receives phase boundaries only; it cannot alter calculation inputs or output.
/// Native engine lifecycle, clocks, filesystem paths, and persistence stay in the runtime adapter.
///
/// # Errors
///
/// Returns the closed OCR failure vocabulary for decode, layout, recognition, or parser failure.
pub fn analyze(
    bytes: &[u8],
    requested_screen_type: RequestedScreenType,
    hints: &OcrHints,
    recognition: &mut dyn RecognitionPort,
    observe: &mut dyn FnMut(OcrPhaseEvent),
) -> Result<OcrAnalysis, OcrFailure> {
    analyze_core(bytes, requested_screen_type, hints, recognition, observe).map_err(engine_failure)
}

fn analyze_core(
    bytes: &[u8],
    requested_screen_type: RequestedScreenType,
    hints: &OcrHints,
    recognition: &mut dyn RecognitionPort,
    observe: &mut dyn FnMut(OcrPhaseEvent),
) -> Result<OcrAnalysis, CoreOcrError> {
    let layout_family = hints.layout_family().map_err(|()| CoreOcrError::Layout)?;
    let image = observe_phase(observe, OcrPhase::Decode, || decode_supported_image(bytes))?;

    observe_phase(observe, OcrPhase::InitializeEngine, || {
        recognition.initialize().map_err(CoreOcrError::from)
    })?;

    let (resolver, player_order) = observe_phase(observe, OcrPhase::DetectPlayerOrder, || {
        let resolver = super::AliasResolver::from_hints(hints);
        let player_order =
            player_order::detect(&image, &resolver, recognition).map_err(CoreOcrError::from)?;
        Ok::<_, CoreOcrError>((resolver, player_order))
    })?;

    let parsed = observe_phase(observe, OcrPhase::Parse, || match requested_screen_type {
        RequestedScreenType::TotalAssets | RequestedScreenType::Revenue => ranked::parse(
            &image,
            requested_screen_type,
            &resolver,
            &player_order,
            recognition,
        ),
        RequestedScreenType::IncidentLog => {
            incident_pipeline::parse(&image, layout_family, &player_order, recognition)
        }
    })?;

    let mut warnings = player_order.warnings;
    warnings.extend(parsed.warnings);
    let profile_id = requested_screen_type.expected_profile_id();
    let warnings_json = serde_json::to_value(&warnings).map_err(|_error| CoreOcrError::Parser)?;
    let payload = serde_json::to_value(DraftPayload {
        requested_screen_type: String::from(requested_screen_type.wire()),
        detected_screen_type: Some(String::from(requested_screen_type.wire())),
        profile_id: Some(String::from(profile_id)),
        players: parsed.players,
        category_payload: parsed.category_payload,
        warnings,
        raw_snippets: None,
    })
    .map_err(|_error| CoreOcrError::Parser)?;
    Ok(OcrAnalysis {
        detected_screen_type: requested_screen_type,
        profile_id: String::from(profile_id),
        payload,
        warnings: warnings_json,
    })
}

fn observe_phase<T, E>(
    observe: &mut dyn FnMut(OcrPhaseEvent),
    phase: OcrPhase,
    operation: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    observe(OcrPhaseEvent::Started(phase));
    let result = operation();
    observe(OcrPhaseEvent::Finished(phase));
    result
}

pub(super) struct ParsedScreen {
    pub(super) players: Vec<super::PlayerDraft>,
    pub(super) category_payload: JsonValue,
    pub(super) warnings: Vec<OcrWarning>,
}

impl From<RecognitionError> for CoreOcrError {
    fn from(error: RecognitionError) -> Self {
        match error {
            RecognitionError::EngineUnavailable => Self::EngineUnavailable,
            RecognitionError::RecognitionFailed | RecognitionError::Dimensions => Self::Parser,
        }
    }
}

impl From<super::geometry::GeometryError> for CoreOcrError {
    fn from(_error: super::geometry::GeometryError) -> Self {
        Self::Layout
    }
}

/// Rejects unsupported dimensions from the header before allocating the decoded pixel buffer.
fn decode_supported_image(bytes: &[u8]) -> Result<DynamicImage, CoreOcrError> {
    if bytes.is_empty() || bytes.len() > MAXIMUM_BYTES {
        return Err(CoreOcrError::Decode);
    }
    let mut decoder = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_error| CoreOcrError::Decode)?
        .into_decoder()
        .map_err(|_error| CoreOcrError::Decode)?;
    let (width, height) = decoder.dimensions();
    if width < MINIMUM_WIDTH
        || height < MINIMUM_HEIGHT
        || width > MAXIMUM_WIDTH
        || height > MAXIMUM_HEIGHT
    {
        return Err(CoreOcrError::Layout);
    }
    // ImageReader::decode reserves the output buffer before passing the remaining budget to
    // the decoder. Preserve that allocation limit when using the header-checked decoder directly.
    let mut limits = Limits::default();
    limits
        .reserve(decoder.total_bytes())
        .map_err(|_error| CoreOcrError::Decode)?;
    decoder
        .set_limits(limits)
        .map_err(|_error| CoreOcrError::Decode)?;
    DynamicImage::from_decoder(decoder).map_err(|_error| CoreOcrError::Decode)
}

const fn engine_failure(error: CoreOcrError) -> OcrFailure {
    match error {
        CoreOcrError::Decode => OcrFailure::DecodeFailed,
        CoreOcrError::Layout => OcrFailure::LayoutUnsupported,
        CoreOcrError::EngineUnavailable => OcrFailure::EngineUnavailable,
        CoreOcrError::Parser => OcrFailure::ParserFailed,
    }
}

#[cfg(test)]
#[expect(
    clippy::expect_used,
    reason = "an in-memory PNG fixture must encode before it can exercise the capability boundary"
)]
mod tests {
    use image::{DynamicImage, ImageFormat, RgbImage};

    use super::*;
    use crate::{PageSegmentationMode, RecognitionFrame, RecognitionLanguage, RecognizedText};

    struct DeterministicRecognizer;

    impl RecognitionPort for DeterministicRecognizer {
        fn initialize(&mut self) -> Result<(), RecognitionError> {
            Ok(())
        }

        fn recognize(
            &mut self,
            _frame: RecognitionFrame<'_>,
            language: RecognitionLanguage,
            _segmentation: PageSegmentationMode,
        ) -> Result<RecognizedText, RecognitionError> {
            let text = match language {
                RecognitionLanguage::General => "ぽんた社長 1億0000万円",
                RecognitionLanguage::IncidentDigits => "1",
            };
            Ok(RecognizedText::new(text, Some(0.9)))
        }
    }

    #[derive(Default)]
    struct UnavailableRecognizer {
        initialize_calls: usize,
        recognize_calls: usize,
    }

    impl RecognitionPort for UnavailableRecognizer {
        fn initialize(&mut self) -> Result<(), RecognitionError> {
            self.initialize_calls = self.initialize_calls.saturating_add(1);
            Err(RecognitionError::EngineUnavailable)
        }

        fn recognize(
            &mut self,
            _frame: RecognitionFrame<'_>,
            _language: RecognitionLanguage,
            _segmentation: PageSegmentationMode,
        ) -> Result<RecognizedText, RecognitionError> {
            self.recognize_calls = self.recognize_calls.saturating_add(1);
            Err(RecognitionError::RecognitionFailed)
        }
    }

    fn png_bytes() -> Vec<u8> {
        let image = DynamicImage::ImageRgb8(RgbImage::new(MINIMUM_WIDTH, MINIMUM_HEIGHT));
        let mut encoded = Cursor::new(Vec::new());
        image
            .write_to(&mut encoded, ImageFormat::Png)
            .expect("in-memory PNG fixture must encode");
        encoded.into_inner()
    }

    #[test]
    fn legacy_layout_hints_keep_recognition_results_and_profile_identifiers() {
        let bytes = png_bytes();
        for (legacy, canonical, expected_layout_profile) in [
            (
                " MoMoTeTsU2 ",
                "momotetsu_2",
                "full-hd-incident-log-compact-v1",
            ),
            ("2", "momotetsu_2", "full-hd-incident-log-compact-v1"),
            ("default", "world", "full-hd-incident-log-v1"),
            (" MOMOTETSU_WORLD ", "world", "full-hd-incident-log-v1"),
            (
                "momotetsu_reiwa",
                "reiwa",
                "full-hd-incident-log-compact-v1",
            ),
        ] {
            let legacy_hints: OcrHints =
                serde_json::from_value(serde_json::json!({"layoutFamily": legacy}))
                    .expect("legacy hints decode");
            let canonical_hints: OcrHints =
                serde_json::from_value(serde_json::json!({"layoutFamily": canonical}))
                    .expect("canonical hints decode");
            let recognize = |hints: &OcrHints| {
                analyze(
                    &bytes,
                    RequestedScreenType::IncidentLog,
                    hints,
                    &mut DeterministicRecognizer,
                    &mut |_| {},
                )
                .expect("known layout produces an incident candidate")
            };
            let actual = recognize(&legacy_hints);
            assert_eq!(actual, recognize(&canonical_hints), "{legacy}");
            assert_eq!(actual.profile_id, "full-hd-incident-log-v1");
            assert_eq!(
                actual
                    .payload
                    .pointer("/category_payload/layout_profile_id"),
                Some(&serde_json::json!(expected_layout_profile))
            );
            assert_eq!(
                actual.payload.pointer("/players/0/incidents/目的地/value"),
                Some(&serde_json::json!(1))
            );
            let output = actual.with_timings(
                crate::OcrTimings::new(0.0, 0.0, 0.0, 0.0, 1.0).expect("valid timing"),
            );
            assert!(
                output.satisfies_contract(RequestedScreenType::IncidentLog, &legacy_hints, 1),
                "legacy input and candidate validation agree"
            );
            assert!(
                output.satisfies_contract(
                    RequestedScreenType::IncidentLog,
                    &OcrHints::default(),
                    1
                ),
                "automatic selection permits a recognized supported profile"
            );
        }
    }

    #[test]
    fn unknown_layout_fails_before_decode_and_cannot_validate_a_ranked_candidate() {
        let hints: OcrHints =
            serde_json::from_value(serde_json::json!({"layoutFamily": "unknown"}))
                .expect("unvalidated hints decode");
        for screen in [
            RequestedScreenType::TotalAssets,
            RequestedScreenType::Revenue,
            RequestedScreenType::IncidentLog,
        ] {
            let mut recognition = UnavailableRecognizer::default();
            let mut events = Vec::new();
            assert_eq!(
                analyze(
                    b"unread image",
                    screen,
                    &hints,
                    &mut recognition,
                    &mut |event| events.push(event)
                ),
                Err(OcrFailure::LayoutUnsupported)
            );
            assert_eq!(recognition.initialize_calls, 0);
            assert_eq!(recognition.recognize_calls, 0);
            assert!(
                events.is_empty(),
                "unknown layout must not start image processing"
            );
        }
        let output = analyze(
            &png_bytes(),
            RequestedScreenType::TotalAssets,
            &OcrHints::default(),
            &mut DeterministicRecognizer,
            &mut |_| {},
        )
        .expect("automatic ranked candidate")
        .with_timings(crate::OcrTimings::new(0.0, 0.0, 0.0, 0.0, 1.0).expect("valid timing"));
        assert!(
            !output.satisfies_contract(RequestedScreenType::TotalAssets, &hints, 1),
            "unknown layout cannot bypass the output contract for ranked screens"
        );
    }

    #[test]
    fn logical_output_is_deterministic_and_runtime_observation_is_one_way() {
        let bytes = png_bytes();
        let mut first_recognizer = DeterministicRecognizer;
        let mut first_events = Vec::new();
        let first = analyze(
            &bytes,
            RequestedScreenType::TotalAssets,
            &OcrHints::default(),
            &mut first_recognizer,
            &mut |event| first_events.push(event),
        )
        .expect("valid ranked screen produces a candidate");
        let mut second_recognizer = DeterministicRecognizer;
        let mut second_events = Vec::new();
        let second = analyze(
            &bytes,
            RequestedScreenType::TotalAssets,
            &OcrHints::default(),
            &mut second_recognizer,
            &mut |event| second_events.push(event),
        )
        .expect("repeated ranked screen produces a candidate");

        assert_eq!(
            first, second,
            "equal inputs and recognition produce equal logic"
        );
        assert_eq!(
            first_events,
            [
                OcrPhaseEvent::Started(OcrPhase::Decode),
                OcrPhaseEvent::Finished(OcrPhase::Decode),
                OcrPhaseEvent::Started(OcrPhase::InitializeEngine),
                OcrPhaseEvent::Finished(OcrPhase::InitializeEngine),
                OcrPhaseEvent::Started(OcrPhase::DetectPlayerOrder),
                OcrPhaseEvent::Finished(OcrPhase::DetectPlayerOrder),
                OcrPhaseEvent::Started(OcrPhase::Parse),
                OcrPhaseEvent::Finished(OcrPhase::Parse),
            ],
            "runtime timing receives boundaries without feeding values into output"
        );
        assert_eq!(first_events, second_events);
        assert!(
            first
                .with_timings(
                    crate::OcrTimings::new(0.0, 0.0, 0.0, 0.0, 1.0).expect("valid timing")
                )
                .satisfies_contract(RequestedScreenType::TotalAssets, &OcrHints::default(), 1),
            "the parser candidate must satisfy the persistence contract"
        );
    }

    #[test]
    fn hinted_noise_cannot_create_a_member_candidate_that_fails_persistence_validation() {
        struct HintedRecognizer(&'static str);

        impl RecognitionPort for HintedRecognizer {
            fn initialize(&mut self) -> Result<(), RecognitionError> {
                Ok(())
            }

            fn recognize(
                &mut self,
                _frame: RecognitionFrame<'_>,
                _language: RecognitionLanguage,
                _segmentation: PageSegmentationMode,
            ) -> Result<RecognizedText, RecognitionError> {
                Ok(RecognizedText::new(self.0, Some(0.9)))
            }
        }

        let bytes = png_bytes();
        for (aliases, recognized, expected_name, expected_member) in [
            (vec!["ーーー社長"], "ーーー社長 1億0000万円", None, None),
            (
                vec!["ーーー社長", "短", "新しい名前社長"],
                "新しい名前社長 1億0000万円",
                Some("新しい名前社長"),
                Some("member-1"),
            ),
        ] {
            let hints: OcrHints = serde_json::from_value(serde_json::json!({
                "knownPlayerAliases": [{"memberId": "member-1", "aliases": aliases}],
            }))
            .expect("bounded hints decode");
            assert!(
                hints.is_valid(),
                "these hints are accepted by the wire contract"
            );
            let analysis = analyze(
                &bytes,
                RequestedScreenType::TotalAssets,
                &hints,
                &mut HintedRecognizer(recognized),
                &mut |_| {},
            )
            .expect("a noisy name must remain a reviewable OCR result");
            let output = analysis.with_timings(
                crate::OcrTimings::new(0.0, 0.0, 0.0, 0.0, 1.0).expect("valid timing"),
            );
            assert_eq!(
                output.payload.pointer("/players/0/raw_player_name/value"),
                Some(&serde_json::json!(expected_name))
            );
            assert_eq!(
                output.payload.pointer("/players/0/member_id"),
                Some(&serde_json::json!(expected_member))
            );
            assert!(
                output.satisfies_contract(RequestedScreenType::TotalAssets, &hints, 1),
                "alias recognition and parent candidate validation must agree"
            );
        }
    }

    #[test]
    fn decode_failure_precedes_native_engine_initialization() {
        let mut recognizer = UnavailableRecognizer::default();
        let mut events = Vec::new();

        let result = analyze(
            b"not-an-image",
            RequestedScreenType::TotalAssets,
            &OcrHints::default(),
            &mut recognizer,
            &mut |event| events.push(event),
        );

        assert_eq!(result, Err(OcrFailure::DecodeFailed));
        assert_eq!(recognizer.initialize_calls, 0);
        assert_eq!(recognizer.recognize_calls, 0);
        assert_eq!(
            events,
            [
                OcrPhaseEvent::Started(OcrPhase::Decode),
                OcrPhaseEvent::Finished(OcrPhase::Decode),
            ],
            "a malformed image must fail before any native dependency is touched"
        );
    }

    #[test]
    fn oversized_encoded_image_fails_before_engine_initialization() {
        let mut bytes = png_bytes();
        bytes.resize(MAXIMUM_BYTES + 1, 0);
        let mut recognizer = UnavailableRecognizer::default();
        assert_eq!(
            analyze(
                &bytes,
                RequestedScreenType::TotalAssets,
                &OcrHints::default(),
                &mut recognizer,
                &mut |_| {},
            ),
            Err(OcrFailure::DecodeFailed)
        );
        assert_eq!(recognizer.initialize_calls, 0);
    }

    #[test]
    fn supported_formats_decode_to_the_same_pixels_at_layout_boundaries() {
        for format in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::WebP] {
            for (width, height) in [
                (MINIMUM_WIDTH, MINIMUM_HEIGHT),
                (MAXIMUM_WIDTH, MAXIMUM_HEIGHT),
            ] {
                let image = DynamicImage::ImageRgb8(RgbImage::from_fn(width, height, |x, y| {
                    image::Rgb([
                        u8::try_from(x % 256).expect("bounded color channel"),
                        u8::try_from(y % 256).expect("bounded color channel"),
                        127,
                    ])
                }));
                let mut encoded = Cursor::new(Vec::new());
                image
                    .write_to(&mut encoded, format)
                    .expect("supported encoder");
                let bytes = encoded.into_inner();
                assert_eq!(
                    decode_supported_image(&bytes).expect("supported layout"),
                    image::load_from_memory(&bytes).expect("reference decode"),
                    "header inspection must preserve decoded pixels for {format:?}"
                );
            }
        }
    }

    #[test]
    fn unsupported_layout_is_rejected_before_pixel_data_or_native_initialization() {
        let image = DynamicImage::ImageRgb8(RgbImage::new(MAXIMUM_WIDTH + 1, MINIMUM_HEIGHT));
        let mut encoded = Cursor::new(Vec::new());
        image
            .write_to(&mut encoded, ImageFormat::Png)
            .expect("PNG fixture");
        let mut bytes = encoded.into_inner();
        // Keep the PNG header and the IDAT chunk header, but omit compressed pixels.
        let pixels_start = bytes
            .windows(4)
            .position(|value| value == b"IDAT")
            .expect("encoded PNG has image data")
            + 4;
        bytes.truncate(pixels_start);
        assert!(
            image::load_from_memory(&bytes).is_err(),
            "pixel data is absent"
        );

        let mut recognizer = UnavailableRecognizer::default();
        assert_eq!(
            analyze(
                &bytes,
                RequestedScreenType::TotalAssets,
                &OcrHints::default(),
                &mut recognizer,
                &mut |_event| {}
            ),
            Err(OcrFailure::LayoutUnsupported),
            "the header must reject unsupported dimensions before decoding pixels"
        );
        assert_eq!(recognizer.initialize_calls, 0);
        assert_eq!(recognizer.recognize_calls, 0);
    }
}

use rstest::rstest;

use super::*;
use crate::ocr::contract::parse_persisted_payload;

const VALID_PAYLOAD: &str =
    include_str!("../../../../../docs/schemas/fixtures/ocr-worker/valid-job-input-v2.json");
const PNG_1X1_BASE64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

#[test]
fn configuration_rejects_remote_plaintext_and_redacts_credentials() {
    let valid = config("https://account.r2.cloudflarestorage.com");
    assert!(valid.is_ok());
    assert!(matches!(
        config("http://account.r2.cloudflarestorage.com"),
        Err(R2ObjectStoreConfigError::Endpoint)
    ));
    assert!(matches!(
        config("https://account.r2.cloudflarestorage.com/path"),
        Err(R2ObjectStoreConfigError::Endpoint)
    ));
    assert!(matches!(
        config("https://user@account.r2.cloudflarestorage.com"),
        Err(R2ObjectStoreConfigError::Endpoint)
    ));
    assert!(matches!(
        config("https://account.r2.cloudflarestorage.com?query=state"),
        Err(R2ObjectStoreConfigError::Endpoint)
    ));
    assert_eq!(
        format!("{:?}", valid_config(valid)),
        "R2ObjectStoreConfig([REDACTED])"
    );
}

#[test]
fn configuration_enforces_credential_bucket_and_reliability_bounds() {
    for invalid in [
        custom_config(
            "https://account.r2.cloudflarestorage.com",
            "Unsafe_Bucket",
            "access",
            "secret",
            Duration::from_secs(20),
            Duration::from_secs(10),
            2,
        ),
        custom_config(
            "https://account.r2.cloudflarestorage.com",
            "safe-bucket",
            "",
            "secret",
            Duration::from_secs(20),
            Duration::from_secs(10),
            2,
        ),
        custom_config(
            "https://account.r2.cloudflarestorage.com",
            "safe-bucket",
            "access",
            "secret",
            Duration::ZERO,
            Duration::from_secs(10),
            2,
        ),
        custom_config(
            "https://account.r2.cloudflarestorage.com",
            "safe-bucket",
            "access",
            "secret",
            Duration::from_secs(10),
            Duration::from_secs(11),
            2,
        ),
        custom_config(
            "https://account.r2.cloudflarestorage.com",
            "safe-bucket",
            "access",
            "secret",
            Duration::from_secs(20),
            Duration::from_secs(10),
            3,
        ),
    ] {
        assert!(invalid.is_err());
    }
}

#[test]
fn sdk_configuration_pins_retry_timeout_region_and_checksum_policy() {
    let source = valid_config(config("https://account.r2.cloudflarestorage.com"));
    let sdk = build_sdk_config(&source);
    assert_eq!(sdk.retry_config().map(RetryConfig::max_attempts), Some(2));
    assert_eq!(
        sdk.timeout_config()
            .and_then(TimeoutConfig::operation_timeout),
        Some(Duration::from_secs(20))
    );
    assert_eq!(
        sdk.timeout_config()
            .and_then(TimeoutConfig::operation_attempt_timeout),
        Some(Duration::from_secs(10))
    );
    assert_eq!(sdk.region().map(Region::as_ref), Some(REGION));
    assert_eq!(
        sdk.response_checksum_validation(),
        Some(&ResponseChecksumValidation::WhenSupported)
    );
}

#[tokio::test]
async fn bounded_reader_rejects_overrun_and_truncation() {
    let exact = vec![7_u8; 128];
    assert_eq!(
        read_bounded(ByteStream::from(exact.clone()), 128).await,
        Ok(exact)
    );
    assert_eq!(
        read_bounded(ByteStream::from(vec![0_u8; 129]), 128).await,
        Err(OcrObjectStoreError::Integrity)
    );
    assert_eq!(
        read_bounded(ByteStream::from(vec![0_u8; 127]), 128).await,
        Err(OcrObjectStoreError::Integrity)
    );
    assert_eq!(
        read_bounded(ByteStream::from(Vec::new()), 3 * 1024 * 1024 + 1).await,
        Err(OcrObjectStoreError::Integrity)
    );
}

#[test]
fn downloaded_bytes_must_match_claims_and_optional_checksum() {
    let bytes = png_bytes();
    let (claims, mut metadata) = image_fixture(&bytes, OcrMediaType::Png);
    let verified = verify_bytes(&claims, &metadata, bytes.clone());
    assert_eq!(verified.as_ref().map(VerifiedSourceImage::width), Ok(1));
    assert_eq!(verified.as_ref().map(VerifiedSourceImage::height), Ok(1));

    metadata.checksum_sha256 = Some(BASE64_STANDARD.encode([0_u8; 32]));
    assert_eq!(
        verify_bytes(&claims, &metadata, bytes.clone()),
        Err(OcrObjectStoreError::Integrity)
    );

    metadata.checksum_sha256 = None;
    assert!(verify_bytes(&claims, &metadata, bytes.clone()).is_ok());
    // Keep the image decodable and its length valid. Only the claimed digest differs.
    let wrong_hash = SourceImageClaims::new(
        claims.object_key().into(),
        "00".repeat(32),
        claims.byte_length(),
        claims.media_type(),
    )
    .unwrap_or_else(|| panic!("valid claim with a different digest"));
    assert_eq!(
        verify_bytes(&wrong_hash, &metadata, bytes),
        Err(OcrObjectStoreError::Integrity)
    );
}

#[test]
fn downloaded_bytes_must_match_the_declared_image_type() {
    let bytes = png_bytes();
    let (claims, metadata) = image_fixture(&bytes, OcrMediaType::Jpeg);
    assert_eq!(
        verify_bytes(&claims, &metadata, bytes),
        Err(OcrObjectStoreError::Integrity)
    );
}

#[rstest]
#[case::width(1921, 1)]
#[case::height(1, 1081)]
fn dimensions_cannot_exceed_full_hd(#[case] width: u32, #[case] height: u32) {
    let mut over_limit = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(width, height)
        .write_to(&mut over_limit, ImageFormat::Png)
        .unwrap_or_else(|error| panic!("encode oversized PNG: {error}"));
    assert_eq!(
        inspect_dimensions(over_limit.get_ref(), OcrMediaType::Png),
        Err(OcrObjectStoreError::Integrity)
    );
}

#[test]
fn parent_header_inspection_rejects_metadata_amplification_within_the_encoded_byte_bound() {
    use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};

    let mut bytes = Vec::new();
    let mut encoder = PngEncoder::new(&mut bytes);
    encoder
        .set_icc_profile(vec![0; source_image::MAXIMUM_BYTES * 2 / 3])
        .unwrap_or_else(|error| panic!("set compressed PNG profile: {error}"));
    encoder
        .set_exif_metadata(vec![0; source_image::MAXIMUM_BYTES / 2])
        .unwrap_or_else(|error| panic!("set PNG metadata: {error}"));
    encoder
        .write_image(&[0, 0, 0], 1, 1, ExtendedColorType::Rgb8)
        .unwrap_or_else(|error| panic!("encode PNG fixture: {error}"));
    assert!(bytes.len() < source_image::MAXIMUM_BYTES);
    assert_eq!(
        ImageReader::with_format(Cursor::new(&bytes), ImageFormat::Png)
            .into_dimensions()
            .unwrap_or_else(|error| panic!("verify unrestricted fixture dimensions: {error}")),
        (1, 1),
        "the fixture must be a valid tiny image whose header amplifies its encoded size"
    );
    let (claims, metadata) = image_fixture(&bytes, OcrMediaType::Png);
    assert_eq!(
        verify_bytes(&claims, &metadata, bytes),
        Err(OcrObjectStoreError::Integrity),
        "valid byte and checksum claims must not bypass the parent's metadata budget"
    );
}

#[test]
fn response_metadata_matching_the_queue_claims_is_accepted() {
    let (claims, metadata) = queue_fixture();
    assert_eq!(validate_response_metadata(&claims, &metadata), Ok(()));
}

#[rstest]
#[case::missing_length(|m: &mut DownloadMetadata| m.content_length = None)]
#[case::missing_type(|m: &mut DownloadMetadata| m.content_type = None)]
#[case::missing_hash(|m: &mut DownloadMetadata| m.stored_sha256 = None)]
#[case::wrong_length(|m: &mut DownloadMetadata| m.content_length = m.content_length.map(|n| n + 1))]
#[case::wrong_type(|m: &mut DownloadMetadata| m.content_type = Some("image/png".into()))]
#[case::wrong_hash(|m: &mut DownloadMetadata| m.stored_sha256 = Some("00".repeat(32)))]
fn response_metadata_must_match_every_queue_claim(#[case] change: fn(&mut DownloadMetadata)) {
    let (claims, mut metadata) = queue_fixture();
    change(&mut metadata);
    assert_eq!(
        validate_response_metadata(&claims, &metadata),
        Err(OcrObjectStoreError::Integrity)
    );
}

fn config(endpoint: &str) -> Result<R2ObjectStoreConfig, R2ObjectStoreConfigError> {
    custom_config(
        endpoint,
        "momo-result-source-images",
        "access",
        "secret",
        Duration::from_secs(20),
        Duration::from_secs(10),
        2,
    )
}

fn custom_config(
    endpoint: &str,
    bucket: &str,
    access_key_id: &str,
    secret_access_key: &str,
    operation_timeout: Duration,
    attempt_timeout: Duration,
    maximum_attempts: u32,
) -> Result<R2ObjectStoreConfig, R2ObjectStoreConfigError> {
    R2ObjectStoreConfig::new(
        endpoint,
        bucket,
        String::from(access_key_id),
        String::from(secret_access_key),
        operation_timeout,
        attempt_timeout,
        maximum_attempts,
    )
}

fn valid_config(
    result: Result<R2ObjectStoreConfig, R2ObjectStoreConfigError>,
) -> R2ObjectStoreConfig {
    match result {
        Ok(config) => config,
        Err(error) => panic!("valid R2 test configuration failed: {error}"),
    }
}

fn queue_fixture() -> (SourceImageClaims, DownloadMetadata) {
    let fields = serde_json::from_str(VALID_PAYLOAD)
        .unwrap_or_else(|error| panic!("shared OCR v2 fixture is invalid: {error}"));
    let input = parse_persisted_payload(&fields)
        .unwrap_or_else(|error| panic!("shared OCR v2 fixture violates the contract: {error}"));
    let payload = input.payload();
    let claims = SourceImageClaims::try_from_payload(payload)
        .unwrap_or_else(|| panic!("a validated payload must produce source claims"));
    let metadata = DownloadMetadata {
        content_length: i64::try_from(payload.byte_length()).ok(),
        content_type: Some(String::from(payload.media_type().wire())),
        stored_sha256: Some(String::from(payload.sha256())),
        checksum_sha256: None,
    };
    (claims, metadata)
}

fn image_fixture(bytes: &[u8], media_type: OcrMediaType) -> (SourceImageClaims, DownloadMetadata) {
    let digest = Sha256::digest(bytes);
    let sha256 = hex::encode(digest);
    let length = u64::try_from(bytes.len()).unwrap_or_else(|error| panic!("image length: {error}"));
    let claims = SourceImageClaims::new(
        "source-images/test".into(),
        sha256.clone(),
        length,
        media_type,
    )
    .unwrap_or_else(|| panic!("bounded fixture claims must be valid"));
    let metadata = DownloadMetadata {
        content_length: i64::try_from(length).ok(),
        content_type: Some(media_type.wire().into()),
        stored_sha256: Some(sha256),
        checksum_sha256: Some(BASE64_STANDARD.encode(digest)),
    };
    (claims, metadata)
}

fn png_bytes() -> Vec<u8> {
    match BASE64_STANDARD.decode(PNG_1X1_BASE64) {
        Ok(bytes) => bytes,
        Err(error) => panic!("fixed PNG fixture is not base64: {error}"),
    }
}

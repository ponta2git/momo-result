//! Limits for an encoded OCR source image throughout its path from storage to the child.

pub const MAXIMUM_BYTES: usize = 3 * 1024 * 1024;
pub const MAXIMUM_WIDTH: u32 = 1920;
pub const MAXIMUM_HEIGHT: u32 = 1080;

#[must_use]
pub fn valid_byte_length(bytes: u64) -> bool {
    usize::try_from(bytes).is_ok_and(|length| (1..=MAXIMUM_BYTES).contains(&length))
}

#[must_use]
pub const fn valid_dimensions(width: u32, height: u32) -> bool {
    width > 0 && height > 0 && width <= MAXIMUM_WIDTH && height <= MAXIMUM_HEIGHT
}

//! Bounds shared by snapshot preparation and admission of new notifications.

/// Maximum UTF-8 bytes before PostgreSQL normalizes the complete envelope.
pub const MAXIMUM_WIRE_BYTES: usize = 512 * 1024;
/// Maximum bytes of an ASCII source identifier (also used by OCR draft references).
pub const MAXIMUM_SOURCE_ID_BYTES: u16 = 200;

/// A longer OCR title is stored as this many Unicode scalars followed by an ellipsis.
pub const OCR_TITLE_PREFIX_CODE_POINTS: u16 = 200;

/// Limits of the analysis payload admitted by current producers.
pub mod analysis {
    /// Matches added to or changed in this result.
    pub const MAXIMUM_LISTED_MATCHES: usize = 50;
    /// Seasons affected by the input changes.
    pub const MAXIMUM_LISTED_SEASONS: usize = 16;
    /// Game, map and season names, in Unicode scalars.
    pub const MAXIMUM_NAME_CODE_POINTS: u16 = 256;
    /// Player and owner display names, in Unicode scalars.
    pub const MAXIMUM_DISPLAY_NAME_CODE_POINTS: u16 = 32;
    /// A match note, in Unicode scalars.
    pub const MAXIMUM_NOTE_CODE_POINTS: u16 = 150;
}

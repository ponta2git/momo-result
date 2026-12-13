use std::cell::OnceCell;

use image::{DynamicImage, GrayImage, Luma, imageops::FilterType};

const COUNT_SCALE: u32 = 5;
const NAME_SCALE: u32 = 2;

pub(crate) fn otsu_binarize(image: &GrayImage) -> GrayImage {
    otsu_scaled::<1>(image)
}

// Integer nearest-neighbour enlargement repeats each pixel in a scale × scale block.
// Threshold directly into the output instead of resampling an intermediate binary image.
fn otsu_scaled<const SCALE: u32>(image: &GrayImage) -> GrayImage {
    let threshold = otsu_threshold(image);
    GrayImage::from_fn(
        image.width().saturating_mul(SCALE),
        image.height().saturating_mul(SCALE),
        |x, y| {
            let value = image.get_pixel(x / SCALE, y / SCALE).0[0];
            Luma([if value > threshold { u8::MAX } else { 0 }])
        },
    )
}

fn otsu_threshold(image: &GrayImage) -> u8 {
    let mut histogram = [0_u64; 256];
    for pixel in image.pixels() {
        if let Some(bucket) = histogram.get_mut(usize::from(pixel.0[0])) {
            *bucket = bucket.saturating_add(1);
        }
    }
    let total = u64::from(image.width()) * u64::from(image.height());
    let levels = (u8::MIN..=u8::MAX).zip(histogram.iter().copied());
    let sum_total = levels.clone().fold(0_u64, |sum, (value, count)| {
        sum.saturating_add(u64::from(value).saturating_mul(count))
    });
    let mut sum_background = 0_u64;
    let mut background_weight = 0_u64;
    let mut maximum_variance = 0.0_f64;
    let mut threshold = 127_u8;
    for (value, count) in levels {
        background_weight = background_weight.saturating_add(count);
        if background_weight == 0 {
            continue;
        }
        let foreground_weight = total.saturating_sub(background_weight);
        if foreground_weight == 0 {
            break;
        }
        sum_background = sum_background.saturating_add(u64::from(value).saturating_mul(count));
        let background_mean = bounded_f64(sum_background) / bounded_f64(background_weight);
        let foreground_mean =
            bounded_f64(sum_total.saturating_sub(sum_background)) / bounded_f64(foreground_weight);
        let difference = background_mean - foreground_mean;
        let variance = bounded_f64(background_weight)
            * bounded_f64(foreground_weight)
            * difference
            * difference;
        if variance > maximum_variance {
            maximum_variance = variance;
            threshold = value;
        }
    }
    threshold
}

/// Returns the original mean for the ranked row inversion decision.
fn enhance_contrast(image: &mut GrayImage, factor: f64) -> f64 {
    let mean = mean_luminance(image);
    let mut levels = [0_u8; 256];
    for (value, adjusted) in (u8::MIN..=u8::MAX).zip(&mut levels) {
        *adjusted = clamped_byte(factor.mul_add(f64::from(value) - mean, mean));
    }
    for Luma([pixel]) in image.pixels_mut() {
        if let Some(&adjusted) = levels.get(usize::from(*pixel)) {
            *pixel = adjusted;
        }
    }
    mean
}

fn invert(image: &GrayImage) -> GrayImage {
    GrayImage::from_fn(image.width(), image.height(), |x, y| {
        Luma([u8::MAX - image.get_pixel(x, y).0[0]])
    })
}

/// Keeps the primary row and prepares fallback images only when recognition reaches them.
/// Cached fallbacks preserve the same pixels and ordering when sparse-text recognition retries.
pub(crate) struct RankedRowVariants {
    primary: GrayImage,
    inverted: Option<OnceCell<GrayImage>>,
    binarized: OnceCell<GrayImage>,
}

impl RankedRowVariants {
    pub(crate) fn new(image: &DynamicImage) -> Self {
        let mut gray = image.to_luma8();
        let mean = enhance_contrast(&mut gray, 2.0);
        Self {
            primary: enlarge(&gray, 2),
            inverted: (mean < 110.0).then(OnceCell::new),
            binarized: OnceCell::new(),
        }
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &GrayImage> {
        std::iter::once(&self.primary)
            .chain(
                self.inverted
                    .iter()
                    .map(|cache| cache.get_or_init(|| invert(&self.primary))),
            )
            .chain(std::iter::once_with(|| {
                self.binarized.get_or_init(|| otsu_binarize(&self.primary))
            }))
    }
}

pub(crate) fn prepare_slot_name_variants(image: &DynamicImage) -> impl Iterator<Item = GrayImage> {
    let gray = image.to_luma8();
    [150_u8, 170, 190].into_iter().map(move |threshold| {
        let prepared = GrayImage::from_fn(gray.width(), gray.height(), |x, y| {
            Luma([if gray.get_pixel(x, y).0[0] > threshold {
                0
            } else {
                u8::MAX
            }])
        });
        enlarge(&prepared, NAME_SCALE)
    })
}

pub(crate) fn prepare_count_cell(image: &DynamicImage) -> GrayImage {
    let mut gray = image.to_luma8();
    enhance_contrast(&mut gray, 4.0);
    enlarge(&gray, COUNT_SCALE)
}

pub(crate) fn prepare_fallback_count_cells(
    image: &DynamicImage,
) -> impl Iterator<Item = GrayImage> {
    let inner = bounded_inner_crop(image, 5, 2, 5, 2);
    count_variants(inner.to_luma8())
}

pub(crate) fn prepare_digit_count_cells(image: &DynamicImage) -> impl Iterator<Item = GrayImage> {
    let right = image.width().min(60);
    let left = 10_u32.min(right.saturating_sub(1));
    let top = 6_u32.min(image.height().saturating_sub(1));
    let bottom = image.height().saturating_sub(5).max(top.saturating_add(1));
    let digit = image.crop_imm(left, top, right.saturating_sub(left), bottom - top);
    count_variants(digit.to_luma8())
}

fn count_variants(gray: GrayImage) -> impl Iterator<Item = GrayImage> {
    [false, true].into_iter().map(move |binary| {
        if binary {
            otsu_scaled::<COUNT_SCALE>(&gray)
        } else {
            let mut sharpened = sharpen(&gray);
            enhance_contrast(&mut sharpened, 5.0);
            enlarge(&sharpened, COUNT_SCALE)
        }
    })
}

fn enlarge(image: &GrayImage, scale: u32) -> GrayImage {
    image::imageops::resize(
        image,
        image.width().saturating_mul(scale),
        image.height().saturating_mul(scale),
        FilterType::Lanczos3,
    )
}

fn bounded_inner_crop(
    image: &DynamicImage,
    left: u32,
    top: u32,
    right: u32,
    bottom: u32,
) -> DynamicImage {
    let x = left.min(image.width().saturating_sub(1));
    let y = top.min(image.height().saturating_sub(1));
    let width = image.width().saturating_sub(x).saturating_sub(right).max(1);
    let height = image
        .height()
        .saturating_sub(y)
        .saturating_sub(bottom)
        .max(1);
    image.crop_imm(x, y, width, height)
}

fn sharpen(image: &GrayImage) -> GrayImage {
    image::imageops::filter3x3(
        image,
        &[
            -0.125, -0.125, -0.125, -0.125, 2.0, -0.125, -0.125, -0.125, -0.125,
        ],
    )
}

fn mean_luminance(image: &GrayImage) -> f64 {
    if image.is_empty() {
        return 255.0;
    }
    let sum = image
        .pixels()
        .fold(0_u64, |current, pixel| current + u64::from(pixel.0[0]));
    let count = u64::from(image.width()) * u64::from(image.height());
    bounded_f64(sum) / bounded_f64(count)
}

#[expect(
    clippy::as_conversions,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value is rounded and clamped to the exact u8 range before conversion"
)]
fn clamped_byte(value: f64) -> u8 {
    value.round().clamp(0.0, f64::from(u8::MAX)) as u8
}

fn bounded_f64(value: u64) -> f64 {
    f64::from(u32::try_from(value).unwrap_or(u32::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contrast_matches_pixel_formula_and_preserves_original_mean() {
        let source = GrayImage::from_fn(259, 1, |x, _| Luma([u8::try_from(x).unwrap_or(0)]));
        let mean = mean_luminance(&source);
        for factor in [2.0_f64, 4.0, 5.0] {
            let mut adjusted = source.clone();
            let original_mean = enhance_contrast(&mut adjusted, factor);
            assert_eq!(original_mean.to_bits(), mean.to_bits());
            for (pixel, output) in source.pixels().zip(adjusted.pixels()) {
                let value = f64::from(pixel.0[0]);
                assert_eq!(
                    output.0[0],
                    clamped_byte(factor.mul_add(value - mean, mean))
                );
            }
        }
    }

    #[test]
    fn scaled_otsu_matches_binary_then_nearest_for_count_cells() {
        for (width, height) in [(1, 1), (37, 39), (55, 46), (78, 71), (88, 71)] {
            let gray = GrayImage::from_fn(width, height, |x, y| {
                Luma([x.wrapping_mul(37).wrapping_add(y * 13).to_le_bytes()[0]])
            });
            let expected = image::imageops::resize(
                &otsu_binarize(&gray),
                width * COUNT_SCALE,
                height * COUNT_SCALE,
                FilterType::Nearest,
            );
            assert_eq!(otsu_scaled::<COUNT_SCALE>(&gray), expected);
        }
    }
}

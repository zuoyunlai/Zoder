use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use image::{GenericImageView, ImageFormat};
use std::io::Cursor;

const MAX_PREVIEW_PIXELS: u64 = 40_000_000;

fn pixels_allowed(width: u32, height: u32) -> bool {
    (width as u64).saturating_mul(height as u64) <= MAX_PREVIEW_PIXELS
}

pub fn preview_data_url(bytes: &[u8], mime: &str, max_dimension: u32) -> String {
    let passthrough = || format!("data:{mime};base64,{}", STANDARD.encode(bytes));
    let resizable = matches!(mime, "image/png" | "image/jpeg" | "image/bmp");
    if !resizable || max_dimension == 0 {
        return passthrough();
    }

    let dimensions = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()
        .and_then(|reader| reader.into_dimensions().ok());
    if let Some((width, height)) = dimensions {
        if !pixels_allowed(width, height) {
            return passthrough();
        }
    }

    let Ok(image) = image::load_from_memory(bytes) else {
        return passthrough();
    };
    let (width, height) = image.dimensions();
    if width <= max_dimension && height <= max_dimension {
        return passthrough();
    }

    let resized = image.resize(
        max_dimension,
        max_dimension,
        image::imageops::FilterType::Triangle,
    );
    let mut output = Cursor::new(Vec::new());
    let encoded = if resized.color().has_alpha() {
        (
            "image/png",
            resized.write_to(&mut output, ImageFormat::Png).is_ok(),
        )
    } else {
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, 82);
        ("image/jpeg", encoder.encode_image(&resized).is_ok())
    };
    if !encoded.1 {
        return passthrough();
    }

    format!(
        "data:{};base64,{}",
        encoded.0,
        STANDARD.encode(output.into_inner())
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD;
    use image::{ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
    use std::io::Cursor;

    fn png_bytes(width: u32, height: u32, alpha: bool) -> Vec<u8> {
        let mut output = Cursor::new(Vec::new());
        if alpha {
            RgbaImage::from_pixel(width, height, Rgba([10, 20, 30, 128]))
                .write_to(&mut output, ImageFormat::Png)
                .unwrap();
        } else {
            RgbImage::from_pixel(width, height, Rgb([10, 20, 30]))
                .write_to(&mut output, ImageFormat::Png)
                .unwrap();
        }
        output.into_inner()
    }

    fn decode_url(url: &str) -> image::DynamicImage {
        let (_, encoded) = url.split_once(',').expect("data url");
        image::load_from_memory(&STANDARD.decode(encoded).unwrap()).unwrap()
    }

    #[test]
    fn downscales_large_images_within_bounds() {
        let url = preview_data_url(&png_bytes(100, 50, true), "image/png", 40);
        let image = decode_url(&url);

        assert_eq!(image.dimensions(), (40, 20));
        assert!(url.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn does_not_upscale_small_images() {
        let url = preview_data_url(&png_bytes(10, 10, true), "image/png", 40);
        let image = decode_url(&url);

        assert_eq!(image.dimensions(), (10, 10));
    }

    #[test]
    fn encodes_opaque_images_as_jpeg() {
        let url = preview_data_url(&png_bytes(100, 50, false), "image/png", 40);
        let image = decode_url(&url);

        assert_eq!(image.dimensions(), (40, 20));
        assert!(url.starts_with("data:image/jpeg;base64,"));
    }

    #[test]
    fn passes_through_formats_it_cannot_resize() {
        let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        let url = preview_data_url(svg.as_bytes(), "image/svg+xml", 40);

        assert_eq!(
            url,
            format!(
                "data:image/svg+xml;base64,{}",
                STANDARD.encode(svg.as_bytes())
            )
        );
    }

    #[test]
    fn rejects_images_above_the_pixel_limit() {
        assert!(pixels_allowed(4000, 4000));
        assert!(!pixels_allowed(10_000, 10_000));
    }

    #[test]
    fn passes_through_corrupt_images() {
        let url = preview_data_url(b"not an image", "image/png", 40);

        assert_eq!(
            url,
            format!("data:image/png;base64,{}", STANDARD.encode(b"not an image"))
        );
    }

    #[test]
    #[ignore = "manual benchmark: cargo test --release image_preview::tests::benchmark_20mb -- --ignored --nocapture"]
    fn benchmark_20mb_image_pipeline() {
        use std::time::Instant;

        let (width, height) = (5472u32, 3648u32);
        let mut source = RgbImage::new(width, height);
        let mut seed: u32 = 0x1234_5678;
        for y in 0..height {
            for x in 0..width {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let value = (seed >> 24) as u8;
                source.put_pixel(
                    x,
                    y,
                    Rgb([
                        value,
                        value.wrapping_add((x % 251) as u8),
                        value.wrapping_add((y % 241) as u8),
                    ]),
                );
            }
        }
        let mut output = Cursor::new(Vec::new());
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, 90);
        encoder.encode_image(&source).unwrap();
        let bytes = output.into_inner();
        println!("jpeg_bytes={}", bytes.len());
        assert!(
            bytes.len() >= 15_000_000,
            "benchmark image is only {} bytes",
            bytes.len()
        );

        let started = Instant::now();
        let url = preview_data_url(&bytes, "image/jpeg", 1600);
        let elapsed = started.elapsed();
        println!("pipeline={elapsed:?} preview_bytes={}", url.len());
        assert!(url.starts_with("data:image/jpeg;base64,"));

        if !cfg!(debug_assertions) {
            assert!(
                elapsed < std::time::Duration::from_secs(1),
                "20 MP preview took {elapsed:?}"
            );
        }
    }
}

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, RgbaImage};
use similar::{ChangeTag, TextDiff};
use wasm_bindgen::prelude::*;

fn expected_len(width: u32, height: u32, rgba: &[u8]) -> Option<usize> {
    let pixels = (width as usize).checked_mul(height as usize)?;
    let bytes = pixels.checked_mul(4)?;
    (pixels > 0 && rgba.len() == bytes).then_some(pixels)
}

fn paper_enhance(luma: &[u8], width: usize, height: usize) -> Vec<u8> {
    const TILE: usize = 48;
    let cols = width.div_ceil(TILE);
    let rows = height.div_ceil(TILE);
    let mut sums = vec![0u64; cols * rows];
    let mut counts = vec![0u32; cols * rows];
    for y in 0..height {
        let row = y * width;
        let tile_row = (y / TILE) * cols;
        for x in 0..width {
            let tile = tile_row + x / TILE;
            sums[tile] += luma[row + x] as u64;
            counts[tile] += 1;
        }
    }
    let means: Vec<f32> = sums
        .iter()
        .zip(&counts)
        .map(|(sum, count)| if *count > 0 { *sum as f32 / *count as f32 } else { 255.0 })
        .collect();

    let mut out = vec![0u8; width * height * 4];
    for y in 0..height {
        let gy = ((y as f32 + 0.5) / TILE as f32 - 0.5).clamp(0.0, (rows - 1) as f32);
        let y0 = gy.floor() as usize;
        let y1 = (y0 + 1).min(rows - 1);
        let fy = gy - y0 as f32;
        let row = y * width;
        for x in 0..width {
            let gx = ((x as f32 + 0.5) / TILE as f32 - 0.5).clamp(0.0, (cols - 1) as f32);
            let x0 = gx.floor() as usize;
            let x1 = (x0 + 1).min(cols - 1);
            let fx = gx - x0 as f32;

            let top = means[y0 * cols + x0] * (1.0 - fx) + means[y0 * cols + x1] * fx;
            let bottom = means[y1 * cols + x0] * (1.0 - fx) + means[y1 * cols + x1] * fx;
            let background = ((top * (1.0 - fy) + bottom * fy) * 1.18).max(32.0);

            let normalized = (luma[row + x] as f32 / background * 255.0).clamp(0.0, 255.0);
            let contrasted = ((normalized - 128.0) * 1.3 + 128.0).clamp(0.0, 255.0);
            let t = ((contrasted - 85.0) / 105.0).clamp(0.0, 1.0);
            let soft = t * t * (3.0 - 2.0 * t) * 255.0;
            let value = (contrasted * 0.25 + soft * 0.75).round().clamp(0.0, 255.0) as u8;

            let i = (row + x) * 4;
            out[i] = value;
            out[i + 1] = value;
            out[i + 2] = value;
            out[i + 3] = 255;
        }
    }
    out
}

fn photo_enhance(rgba: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 4];
    for y in 0..height {
        let y0 = y.saturating_sub(1);
        let y2 = (y + 1).min(height - 1);
        for x in 0..width {
            let x0 = x.saturating_sub(1);
            let x2 = (x + 1).min(width - 1);
            let o = (y * width + x) * 4;
            for c in 0..3 {
                let px = |xx: usize, yy: usize| rgba[(yy * width + xx) * 4 + c] as f32;
                let center = px(x, y);
                let blur = (px(x0, y0)
                    + 2.0 * px(x, y0)
                    + px(x2, y0)
                    + 2.0 * px(x0, y)
                    + 4.0 * center
                    + 2.0 * px(x2, y)
                    + px(x0, y2)
                    + 2.0 * px(x, y2)
                    + px(x2, y2))
                    / 16.0;
                let sharpened = center + 0.45 * (center - blur);
                let contrasted = (sharpened - 128.0) * 1.18 + 128.0;
                out[o + c] = contrasted.round().clamp(0.0, 255.0) as u8;
            }
            out[o + 3] = rgba[o + 3];
        }
    }
    out
}

/// Mejora una imagen RGBA para OCR. Devuelve un buffer RGBA del mismo tamaño.
#[wasm_bindgen]
pub fn preprocess_scan(rgba: &[u8], width: u32, height: u32, mode: &str) -> Vec<u8> {
    let Some(pixels) = expected_len(width, height, rgba) else {
        return Vec::new();
    };
    let w = width as usize;
    let h = height as usize;
    match mode {
        "paper" => {
            let mut luma = vec![0u8; pixels];
            for (i, px) in rgba.chunks_exact(4).enumerate() {
                let y = 0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32;
                luma[i] = y.round().clamp(0.0, 255.0) as u8;
            }
            paper_enhance(&luma, w, h)
        }
        "photo" => photo_enhance(rgba, w, h),
        _ => rgba.to_vec(),
    }
}

/// Redimensiona si supera `max_dim` y codifica la imagen RGBA como JPEG.
#[wasm_bindgen]
pub fn compress_image_rgba(
    rgba: &[u8],
    width: u32,
    height: u32,
    quality: u8,
    max_dim: u32,
) -> Vec<u8> {
    if expected_len(width, height, rgba).is_none() {
        return Vec::new();
    }
    let Some(image) = RgbaImage::from_raw(width, height, rgba.to_vec()) else {
        return Vec::new();
    };
    let image = if max_dim > 0 && (width > max_dim || height > max_dim) {
        let scale = max_dim as f64 / width.max(height) as f64;
        let new_width = ((width as f64 * scale).round() as u32).max(1);
        let new_height = ((height as f64 * scale).round() as u32).max(1);
        image::imageops::resize(&image, new_width, new_height, FilterType::Lanczos3)
    } else {
        image
    };
    let rgb = DynamicImage::ImageRgba8(image).to_rgb8();
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, quality.clamp(1, 100));
    if encoder.encode_image(&rgb).is_err() {
        return Vec::new();
    }
    out
}

fn json_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

fn json_array(out: &mut String, lines: &[String]) {
    out.push('[');
    for (i, line) in lines.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('"');
        out.push_str(&json_escape(line));
        out.push('"');
    }
    out.push(']');
}

/// Compara dos textos línea a línea y devuelve un JSON con los cambios.
#[wasm_bindgen]
pub fn fast_text_diff(text_a: &str, text_b: &str) -> String {
    let diff = TextDiff::from_lines(text_a, text_b);
    let mut changes: Vec<(&'static str, String)> = Vec::new();
    let mut added = Vec::new();
    let mut removed = Vec::new();
    let mut equal = Vec::new();

    for change in diff.iter_all_changes() {
        let raw = change.value().strip_suffix('\n').unwrap_or(change.value());
        let line = raw.strip_suffix('\r').unwrap_or(raw).to_string();
        let kind = match change.tag() {
            ChangeTag::Delete => {
                removed.push(line.clone());
                "removed"
            }
            ChangeTag::Insert => {
                added.push(line.clone());
                "added"
            }
            ChangeTag::Equal => {
                equal.push(line.clone());
                "equal"
            }
        };
        changes.push((kind, line));
    }

    let mut out = String::from("{\"changes\":[");
    for (i, (kind, line)) in changes.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"type\":\"");
        out.push_str(kind);
        out.push_str("\",\"text\":\"");
        out.push_str(&json_escape(line));
        out.push_str("\"}");
    }
    out.push_str("],\"added\":");
    json_array(&mut out, &added);
    out.push_str(",\"removed\":");
    json_array(&mut out, &removed);
    out.push_str(",\"equal\":");
    json_array(&mut out, &equal);
    out.push_str(",\"summary\":{\"added\":");
    out.push_str(&added.len().to_string());
    out.push_str(",\"removed\":");
    out.push_str(&removed.len().to_string());
    out.push_str(",\"equal\":");
    out.push_str(&equal.len().to_string());
    out.push_str(",\"total\":");
    out.push_str(&changes.len().to_string());
    out.push_str("}}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preprocess_keeps_dimensions_and_alpha() {
        let mut rgba = vec![180u8; 16 * 8 * 4];
        for px in rgba.chunks_exact_mut(4) {
            px[3] = 255;
        }
        let paper = preprocess_scan(&rgba, 16, 8, "paper");
        let photo = preprocess_scan(&rgba, 16, 8, "photo");
        assert_eq!(paper.len(), rgba.len());
        assert_eq!(photo.len(), rgba.len());
        assert!(paper.chunks_exact(4).all(|p| p[3] == 255));
        assert!(photo.chunks_exact(4).all(|p| p[3] == 255));
        assert!(preprocess_scan(&rgba[..10], 16, 8, "paper").is_empty());
    }

    #[test]
    fn compress_returns_jpeg() {
        let rgba = vec![128u8; 64 * 32 * 4];
        let jpeg = compress_image_rgba(&rgba, 64, 32, 80, 32);
        assert!(jpeg.starts_with(&[0xff, 0xd8]));
        assert!(jpeg.ends_with(&[0xff, 0xd9]));
        assert!(compress_image_rgba(&rgba[..5], 64, 32, 80, 32).is_empty());
    }

    #[test]
    fn diff_reports_line_changes() {
        let json = fast_text_diff("uno\ndos\ntres\n", "uno\ntres\ncuatro\n");
        assert!(json.contains("\"added\":[\"cuatro\"]"));
        assert!(json.contains("\"removed\":[\"dos\"]"));
        assert!(json.contains("\"equal\":[\"uno\",\"tres\"]"));
        assert!(json.contains("\"summary\":{\"added\":1,\"removed\":1,\"equal\":2,\"total\":4}"));
    }
}

use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::time::Duration;

use image::{DynamicImage, ImageDecoder, ImageFormat, RgbaImage};

pub const PDF_EXTS: &[&str] = &["pdf"];
pub const IMAGE_EXTS: &[&str] = &[
    "png", "apng", "jpg", "jpeg", "jpe", "jfif", "gif", "webp", "bmp", "avif",
    "svg", "ico", "cur", "tif", "tiff", "heic", "heif", "hif", "jxl",
];
pub const HEIC_EXTS: &[&str] = &["heic", "heif", "hif"];
pub const TIFF_EXTS: &[&str] = &["tif", "tiff"];
pub const JXL_EXTS: &[&str] = &["jxl"];

pub const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_REMOTE_IMAGE_BYTES: usize = 64 * 1024 * 1024;

pub fn ext_of(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn kind_of_path(path: &Path) -> Option<&'static str> {
    let ext = ext_of(path);
    if PDF_EXTS.contains(&ext.as_str()) {
        return Some("pdf");
    }
    if IMAGE_EXTS.contains(&ext.as_str()) {
        return Some("image");
    }
    if let Ok(mut file) = fs::File::open(path) {
        use std::io::Read;
        let mut head = [0u8; 5];
        if file.read_exact(&mut head).is_ok() && &head == b"%PDF-" {
            return Some("pdf");
        }
    }
    None
}

pub fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "apng" => "image/apng",
        "jpg" | "jpeg" | "jpe" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "ico" | "cur" => "image/x-icon",
        "tif" | "tiff" => "image/tiff",
        "heic" => "image/heic",
        "heif" | "hif" => "image/heif",
        "jxl" => "image/jxl",
        _ => "application/octet-stream",
    }
}

pub fn decode_tiff_to_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let cursor = Cursor::new(bytes);
    let mut decoder = image::codecs::tiff::TiffDecoder::new(cursor)
        .map_err(|e| format!("TIFF 디코딩 실패: {e}"))?;
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)
        .map_err(|e| format!("TIFF 이미지 읽기 실패: {e}"))?;
    img.apply_orientation(orientation);
    encode_dynamic_png(&img)
}

pub fn decode_jxl_to_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let image = jxl_oxide::JxlImage::builder()
        .read(Cursor::new(bytes))
        .map_err(|e| format!("JPEG XL 헤더 파싱 실패: {e}"))?;
    let render = image
        .render_frame(0)
        .map_err(|e| format!("JPEG XL 프레임 디코딩 실패: {e}"))?;
    let fb = render.image_all_channels();
    let width = fb.width() as u32;
    let height = fb.height() as u32;
    let channels = fb.channels();
    let samples = fb.buf();

    if width == 0 || height == 0 {
        return Err("JPEG XL 이미지 크기를 확인할 수 없습니다.".to_string());
    }

    let mut rgba = Vec::with_capacity((width * height * 4) as usize);
    let to_u8 = |v: f32| -> u8 { (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8 };

    match channels {
        1 => {
            for &g in samples {
                let b = to_u8(g);
                rgba.extend_from_slice(&[b, b, b, 255]);
            }
        }
        2 => {
            for chunk in samples.chunks_exact(2) {
                let g = to_u8(chunk[0]);
                let a = to_u8(chunk[1]);
                rgba.extend_from_slice(&[g, g, g, a]);
            }
        }
        3 => {
            for chunk in samples.chunks_exact(3) {
                rgba.extend_from_slice(&[to_u8(chunk[0]), to_u8(chunk[1]), to_u8(chunk[2]), 255]);
            }
        }
        c if c >= 4 => {
            for chunk in samples.chunks_exact(c) {
                rgba.extend_from_slice(&[
                    to_u8(chunk[0]),
                    to_u8(chunk[1]),
                    to_u8(chunk[2]),
                    to_u8(chunk[3]),
                ]);
            }
        }
        _ => return Err("지원하지 않는 JPEG XL 채널 수입니다.".to_string()),
    }

    let img = RgbaImage::from_raw(width, height, rgba)
        .ok_or_else(|| "JPEG XL 픽셀 버퍼 생성 실패".to_string())?;
    encode_dynamic_png(&DynamicImage::ImageRgba8(img))
}

pub fn decode_heic_to_png(path: Option<&Path>, bytes: &[u8]) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_dir = std::env::temp_dir().join(format!("toosee-heic-{}-{ts}", std::process::id()));
        fs::create_dir_all(&tmp_dir).map_err(|e| format!("임시 디렉터리 생성 실패: {e}"))?;

        let input_path = if let Some(p) = path {
            p.to_path_buf()
        } else {
            let p = tmp_dir.join("input.heic");
            fs::write(&p, bytes).map_err(|e| format!("임시 HEIC 쓰기 실패: {e}"))?;
            p
        };
        let out_path = tmp_dir.join("output.png");

        let status = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png"])
            .arg(&input_path)
            .arg("--out")
            .arg(&out_path)
            .output()
            .map_err(|e| format!("sips 실행 실패: {e}"))?;

        let result = if status.status.success() {
            fs::read(&out_path).map_err(|e| format!("변환된 PNG 읽기 실패: {e}"))
        } else {
            let stderr = String::from_utf8_lossy(&status.stderr);
            Err(format!("HEIC 변환 실패: {}", stderr.trim()))
        };
        let _ = fs::remove_dir_all(&tmp_dir);
        result
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (path, bytes);
        Err("이 운영체제에서는 HEIC/HEIF 변환 코덱이 기본 포함되지 않았습니다. PNG 또는 JPEG로 변환해 열어 주세요.".to_string())
    }
}

fn encode_dynamic_png(img: &DynamicImage) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .map_err(|e| format!("PNG 인코딩 실패: {e}"))?;
    Ok(out)
}

/// Normalizes TIFF / JXL / HEIC bytes to PNG when needed; returns (bytes, mime).
pub fn normalize_image_bytes(
    ext: &str,
    path: Option<&Path>,
    bytes: Vec<u8>,
) -> Result<(Vec<u8>, String), String> {
    if TIFF_EXTS.contains(&ext) {
        let png = decode_tiff_to_png(&bytes)?;
        return Ok((png, "image/png".to_string()));
    }
    if JXL_EXTS.contains(&ext) {
        let png = decode_jxl_to_png(&bytes)?;
        return Ok((png, "image/png".to_string()));
    }
    if HEIC_EXTS.contains(&ext) {
        let png = decode_heic_to_png(path, &bytes)?;
        return Ok((png, "image/png".to_string()));
    }
    Ok((bytes, mime_for_ext(ext).to_string()))
}

pub struct FetchedImage {
    pub name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// Downloads an image from an HTTP(S) URL in Rust (bypassing browser CORS).
pub fn fetch_image_from_url(raw_url: &str) -> Result<FetchedImage, String> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed).map_err(|_| "올바른 이미지 URL이 아닙니다.".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("http 또는 https 이미지 URL만 가져올 수 있습니다.".to_string()),
    }

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(25))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 TooSee/2.0")
        .build()
        .map_err(|e| format!("HTTP 클라이언트 오류: {e}"))?;

    let resp = client
        .get(parsed.clone())
        .send()
        .map_err(|e| format!("이미지를 다운로드할 수 없습니다: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("이미지 다운로드 실패 (HTTP {})", resp.status().as_u16()));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    if let Some(len) = resp.content_length() {
        if len as usize > MAX_REMOTE_IMAGE_BYTES {
            return Err("인터넷 이미지가 너무 큽니다 (최대 64MB).".to_string());
        }
    }

    let bytes = resp
        .bytes()
        .map_err(|e| format!("이미지 데이터 수신 실패: {e}"))?
        .to_vec();

    if bytes.is_empty() {
        return Err("비어 있는 이미지 응답입니다.".to_string());
    }
    if bytes.len() > MAX_REMOTE_IMAGE_BYTES {
        return Err("인터넷 이미지가 너무 큽니다 (최대 64MB).".to_string());
    }

    // Derive file name & extension from URL path or Content-Type
    let url_name = parsed
        .path_segments()
        .and_then(|mut s| s.next_back())
        .filter(|s| !s.is_empty())
        .unwrap_or("web-image")
        .to_string();

    let url_ext = Path::new(&url_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let ext = if IMAGE_EXTS.contains(&url_ext.as_str()) {
        url_ext
    } else {
        match content_type.as_str() {
            "image/png" => "png",
            "image/jpeg" | "image/jpg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            "image/bmp" => "bmp",
            "image/avif" => "avif",
            "image/svg+xml" => "svg",
            "image/tiff" => "tiff",
            "image/heic" => "heic",
            "image/heif" => "heif",
            "image/jxl" => "jxl",
            "image/x-icon" | "image/vnd.microsoft.icon" => "ico",
            _ => detect_image_ext_from_magic(&bytes)
                .ok_or_else(|| "URL에서 이미지 데이터를 찾을 수 없습니다.".to_string())?,
        }
        .to_string()
    };

    let (norm_bytes, norm_mime) = normalize_image_bytes(&ext, None, bytes)?;
    let final_name = if url_name.contains('.') {
        url_name
    } else {
        format!("{url_name}.{ext}")
    };

    Ok(FetchedImage {
        name: final_name,
        mime: norm_mime,
        bytes: norm_bytes,
    })
}

fn detect_image_ext_from_magic(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        return Some("webp");
    }
    if b.starts_with(b"BM") {
        return Some("bmp");
    }
    if b.starts_with(b"II*\0") || b.starts_with(b"MM\0*") {
        return Some("tiff");
    }
    if b.starts_with(&[0xFF, 0x0A])
        || (b.len() >= 12 && &b[0..12] == b"\x00\x00\x00\x0CJXL \x0D\x0A\x87\x0A")
    {
        return Some("jxl");
    }
    if b.len() >= 12 && &b[4..8] == b"ftyp" {
        let brand = &b[8..12];
        if matches!(brand, b"heic" | b"heix" | b"hevc" | b"mif1" | b"msf1") {
            return Some("heic");
        }
        if matches!(brand, b"avif" | b"avis") {
            return Some("avif");
        }
    }
    let trimmed = std::str::from_utf8(&b[..b.len().min(256)]).ok()?.trim_start();
    if trimmed.starts_with("<svg") || trimmed.starts_with("<?xml") && trimmed.contains("<svg") {
        return Some("svg");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_magic_headers() {
        assert_eq!(
            detect_image_ext_from_magic(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
            Some("png")
        );
        assert_eq!(detect_image_ext_from_magic(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(detect_image_ext_from_magic(b"RIFF\x00\x00\x00\x00WEBP"), Some("webp"));
        assert_eq!(detect_image_ext_from_magic(b"II*\x00rest"), Some("tiff"));
        assert_eq!(detect_image_ext_from_magic(&[0xFF, 0x0A, 0x00]), Some("jxl"));
        assert_eq!(detect_image_ext_from_magic(b"<svg xmlns='x'></svg>"), Some("svg"));
        assert_eq!(detect_image_ext_from_magic(b"not an image"), None);
    }

    #[test]
    fn rejects_non_http_urls() {
        assert!(fetch_image_from_url("file:///etc/passwd").is_err());
        assert!(fetch_image_from_url("javascript:alert(1)").is_err());
        assert!(fetch_image_from_url("not a url").is_err());
    }

    #[test]
    fn decodes_tiff_to_png() {
        let mut tiff_bytes = Vec::new();
        let img = DynamicImage::ImageRgba8(RgbaImage::from_pixel(2, 2, image::Rgba([255, 0, 0, 255])));
        img.write_to(&mut Cursor::new(&mut tiff_bytes), ImageFormat::Tiff)
            .unwrap();
        let png = decode_tiff_to_png(&tiff_bytes).unwrap();
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    }
}

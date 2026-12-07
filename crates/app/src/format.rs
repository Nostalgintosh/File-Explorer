//! How Explorer writes sizes, dates, counts and file types.

use fe_core::list::Entry;

const UNITS: [&str; 6] = ["bytes", "KB", "MB", "GB", "TB", "PB"];

fn thousands(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// "0 bytes", "812 bytes", "977 KB", "4.26 MB", "12.5 GB".
pub fn size(bytes: u64) -> String {
    if bytes == 0 {
        return "0 bytes".into();
    }
    if bytes < 1024 {
        return format!("{bytes} bytes");
    }
    let mut value = bytes as f64 / 1024.0;
    let mut unit = 1;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 1 {
        return format!("{} KB", thousands(value.ceil() as u64));
    }
    let digits = if value >= 100.0 { 0 } else if value >= 10.0 { 1 } else { 2 };
    format!("{value:.digits$} {}", UNITS[unit])
}

pub fn bytes(n: u64) -> String {
    format!("{} bytes", thousands(n))
}

/// Explorer's date column: M/D/YYYY h:mm AM/PM, local time.
pub fn date(ms: f64) -> String {
    use chrono::{Local, TimeZone};
    if ms <= 0.0 {
        return String::new();
    }
    match Local.timestamp_millis_opt(ms as i64) {
        chrono::LocalResult::Single(t) | chrono::LocalResult::Ambiguous(t, _) => t.format("%-m/%-d/%Y %-I:%M %p").to_string(),
        chrono::LocalResult::None => String::new(),
    }
}

pub fn items(n: usize) -> String {
    if n == 1 {
        "1 item".into()
    } else {
        format!("{} items", thousands(n as u64))
    }
}

fn kind_name(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "docx" => "Microsoft Word Document",
        "doc" => "Microsoft Word 97-2003 Document",
        "xlsx" => "Microsoft Excel Worksheet",
        "xls" => "Microsoft Excel 97-2003 Worksheet",
        "pptx" => "Microsoft PowerPoint Presentation",
        "ppt" => "Microsoft PowerPoint 97-2003 Presentation",
        "pdf" => "PDF Document",
        "txt" => "Text Document",
        "md" => "Markdown Document",
        "rtf" => "Rich Text Document",
        "csv" => "Comma Separated Values File",
        "png" => "PNG Image",
        "jpg" | "jpeg" => "JPEG Image",
        "gif" => "GIF Image",
        "webp" => "WebP Image",
        "bmp" => "Bitmap Image",
        "svg" => "SVG Image",
        "ico" => "Icon",
        "heic" => "HEIF Image",
        "tiff" | "tif" => "TIFF Image",
        "avif" => "AVIF Image",
        "mp3" => "MP3 Audio",
        "wav" => "Wave Audio",
        "flac" => "FLAC Audio",
        "m4a" => "MPEG-4 Audio",
        "aac" => "AAC Audio",
        "ogg" => "OGG Audio",
        "mp4" => "MP4 Video",
        "mov" => "QuickTime Movie",
        "mkv" => "Matroska Video",
        "avi" => "AVI Video",
        "webm" => "WebM Video",
        "m4v" => "MPEG-4 Video",
        "zip" => "Compressed (zipped) Folder",
        "rar" => "RAR Archive",
        "7z" => "7-Zip Archive",
        "tar" => "TAR Archive",
        "gz" => "GZip Archive",
        "dmg" => "Apple Disk Image",
        "iso" => "Disc Image File",
        "exe" | "app" => "Application",
        "msi" => "Windows Installer Package",
        "dll" => "Application Extension",
        "sh" => "Shell Script",
        "ps1" => "PowerShell Script",
        "bat" => "Windows Batch File",
        "py" => "Python Source File",
        "js" => "JavaScript File",
        "ts" => "TypeScript File",
        "json" => "JSON Source File",
        "html" => "HTML Document",
        "css" => "Cascading Style Sheet",
        "xml" => "XML Document",
        "yaml" | "yml" => "YAML Document",
        "ttf" => "TrueType Font File",
        "otf" => "OpenType Font File",
        "lnk" => "Shortcut",
        "url" => "Internet Shortcut",
        "gdoc" => "Google Docs Document",
        "gsheet" => "Google Sheets Spreadsheet",
        "gslides" => "Google Slides Presentation",
        "gdraw" => "Google Drawing",
        "gform" => "Google Form",
        "gsite" => "Google Site",
        "gjam" => "Google Jamboard",
        "protondoc" => "Proton Docs Document",
        "protonsheet" => "Proton Sheets Spreadsheet",
        "protonslides" => "Proton Slides Presentation",
        "rs" => "Rust Source File",
        "c" => "C Source File",
        "h" => "C Header File",
        "cpp" => "C++ Source File",
        "cs" => "C# Source File",
        "slint" => "Slint Interface File",
        "toml" => "TOML Document",
        _ => return None,
    })
}

pub fn is_app(e: &Entry) -> bool {
    e.is_dir && e.name.to_lowercase().ends_with(".app")
}

pub fn kind(e: &Entry) -> String {
    if is_app(e) {
        return "Application".into();
    }
    if e.is_dir {
        return if e.is_link { "Folder Shortcut".into() } else { "File folder".into() };
    }
    if e.is_link {
        return "Shortcut".into();
    }
    if let Some(k) = kind_name(&e.ext) {
        return k.into();
    }
    if e.ext.is_empty() {
        "File".into()
    } else {
        format!("{} File", e.ext.to_uppercase())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_read_like_explorer() {
        assert_eq!(size(0), "0 bytes");
        assert_eq!(size(812), "812 bytes");
        assert_eq!(size(1_000_000), "977 KB");
        assert_eq!(size(1_542_000), "1.47 MB");
        assert_eq!(size(4_466_000), "4.26 MB");
        assert_eq!(size(13_421_772_800), "12.5 GB");
        assert_eq!(bytes(1_234_567), "1,234,567 bytes");
        assert_eq!(items(1), "1 item");
        assert_eq!(items(1200), "1,200 items");
    }
}

//! A project's own logo, for its cover in the page: a logo, app icon or favicon it keeps
//! in one of the usual places. Files are only read, never changed.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

/// Where projects usually keep one, best first: a drawn logo before an app icon, and both
/// before a favicon, which is often tiny.
const PLACES: &[&str] = &[
    "logo.svg", "logo.png", "icon.svg", "icon.png",
    "assets/logo.svg", "assets/logo.png", "assets/icon.svg", "assets/icon.png", "assets/images/logo.png",
    "public/logo.svg", "public/logo.png", "public/icon.svg", "public/icon.png",
    "static/logo.svg", "static/logo.png", "images/logo.svg", "images/logo.png", "img/logo.svg", "img/logo.png",
    "docs/logo.svg", "docs/logo.png", ".github/logo.svg", ".github/logo.png",
    // Next.js keeps its icons in the app folder.
    "app/icon.svg", "app/icon.png", "src/app/icon.svg", "src/app/icon.png",
    "app/apple-icon.png", "public/apple-touch-icon.png", "apple-touch-icon.png",
    // Flutter's web icon.
    "web/icons/Icon-192.png",
    "public/favicon.svg", "public/favicon.png", "static/favicon.svg", "static/favicon.png",
    "favicon.svg", "favicon.png", "ui/favicon.svg", "web/favicon.png",
    "public/favicon.ico", "static/favicon.ico", "app/favicon.ico", "src/app/favicon.ico", "favicon.ico",
];

/// Larger is a photo or a splash screen, not a logo.
pub const MAX_BYTES: u64 = 512 * 1024;

/// The first logo found in `folder`: its media type and bytes.
pub fn find(folder: &Path) -> Option<(&'static str, Vec<u8>)> {
    let root = fs::canonicalize(folder).ok()?;
    PLACES.iter().find_map(|place| read(&root, &root.join(place)))
}

fn read(root: &Path, path: &Path) -> Option<(&'static str, Vec<u8>)> {
    // A link may lead out of the project: follow one only to a file inside it. Looking and
    // opening are two steps, but changing the link between them takes write access to the
    // project, and what is read must still be an image.
    let real = fs::canonicalize(path).ok()?;
    if !real.starts_with(root) {
        return None;
    }
    let file = File::open(&real).ok()?;
    // Size and kind from the file that was opened, not from the name looked up.
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    Some((kind(&bytes)?, bytes))
}

/// What the bytes are, from how they start, whatever the file is called: only the
/// images a browser shows in an <img>, where an SVG's scripts never run.
pub fn kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(&[0, 0, 1, 0]) {
        Some("image/x-icon")
    } else if is_svg(bytes) {
        Some("image/svg+xml")
    } else {
        None
    }
}

fn is_svg(bytes: &[u8]) -> bool {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]);
    let head = head.trim_start_matches('\u{feff}').trim_start();
    head.starts_with('<') && head.contains("<svg")
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    const SVG: &[u8] = b"<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";

    fn project(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("paddock-logos-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn knows_images_by_their_bytes() {
        assert_eq!(kind(PNG), Some("image/png"));
        assert_eq!(kind(SVG), Some("image/svg+xml"));
        assert_eq!(kind(b"\xef\xbb\xbf  <svg viewBox=\"0 0 1 1\"></svg>"), Some("image/svg+xml"));
        assert_eq!(kind(b"GIF89a...."), Some("image/gif"));
        assert_eq!(kind(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(kind(&[0, 0, 1, 0, 1, 0]), Some("image/x-icon"));
        assert_eq!(kind(b"#!/bin/sh\necho hi"), None);
        assert_eq!(kind(b"<html><body>not a picture</body></html>"), None);
    }

    #[test]
    fn finds_the_best_logo_and_leaves_the_rest() {
        let dir = project("best");
        assert_eq!(find(&dir), None, "an empty project has none");
        fs::create_dir_all(dir.join("public")).unwrap();
        fs::write(dir.join("public/favicon.ico"), [0, 0, 1, 0, 1, 0]).unwrap();
        assert_eq!(find(&dir).unwrap().0, "image/x-icon");
        // A logo is picked before a favicon.
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("assets/logo.svg"), SVG).unwrap();
        assert_eq!(find(&dir), Some(("image/svg+xml", SVG.to_vec())));
        // A file named like a logo that is not an image is passed over.
        fs::write(dir.join("logo.png"), b"not an image").unwrap();
        assert_eq!(find(&dir).unwrap().0, "image/svg+xml");
        // So is one too big to be a logo.
        let mut big = PNG.to_vec();
        big.resize(MAX_BYTES as usize + 1, 0);
        fs::write(dir.join("logo.svg"), &big).unwrap();
        assert_eq!(find(&dir).unwrap().0, "image/svg+xml");
        // Nothing in the project was changed.
        assert_eq!(fs::read(dir.join("logo.png")).unwrap(), b"not an image");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn follows_links_only_inside_the_project() {
        let dir = project("links");
        let outside = project("links-outside");
        fs::write(outside.join("secret.png"), PNG).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.png"), dir.join("logo.png")).unwrap();
        assert_eq!(find(&dir), None, "a link out of the project is not followed");
        // A folder where the first file would be is passed over.
        fs::create_dir_all(dir.join("logo.svg")).unwrap();
        assert_eq!(find(&dir), None);
        fs::create_dir_all(dir.join("art")).unwrap();
        fs::write(dir.join("art/mark.svg"), SVG).unwrap();
        std::os::unix::fs::symlink(dir.join("art/mark.svg"), dir.join("icon.svg")).unwrap();
        assert_eq!(find(&dir).unwrap().0, "image/svg+xml", "a link within it is followed");
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }
}

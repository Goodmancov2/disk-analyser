//! Renders real SF Symbols (via AppKit) to PNG so the webview can use them as
//! CSS masks and map icons. Rendered on demand, cached in the data dir; nothing
//! from Apple's symbol set is committed to the repo.

use crate::state::AppState;
use serde_json::Value;

pub async fn png(st: &AppState, name: &str, size: f64, weight: &str) -> Option<Vec<u8>> {
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.') || name.len() > 80 {
        return None;
    }
    let dir = st.data_dir.join("symbols");
    let file = dir.join(format!("{name}-{size}-{weight}.png"));
    if let Ok(b) = std::fs::read(&file) {
        return Some(b);
    }
    let (n, w) = (name.to_string(), weight.to_string());
    let app = st.app.get()?.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    // AppKit drawing on the main thread.
    app.run_on_main_thread(move || {
        let _ = tx.send(render(&n, size, &w));
    })
    .ok()?;
    let bytes = rx.await.ok()??;
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&file, &bytes);
    Some(bytes)
}

#[cfg(target_os = "macos")]
fn render(name: &str, point_size: f64, weight: &str) -> Option<Vec<u8>> {
    use objc2::rc::Retained;
    use objc2::AnyThread;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSCalibratedRGBColorSpace, NSGraphicsContext, NSImage,
        NSImageSymbolConfiguration,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};

    let w = match weight {
        "ultralight" => -0.8,
        "thin" => -0.6,
        "light" => -0.4,
        "medium" => 0.23,
        "semibold" => 0.3,
        "bold" => 0.4,
        _ => 0.0,
    };
    unsafe {
        let img = NSImage::imageWithSystemSymbolName_accessibilityDescription(&NSString::from_str(name), None)?;
        let cfg = NSImageSymbolConfiguration::configurationWithPointSize_weight(point_size, w);
        let img: Retained<NSImage> = img.imageWithSymbolConfiguration(&cfg)?;
        let size = img.size();
        let scale = 2.0;
        let (pw, ph) = ((size.width * scale).ceil() as isize, (size.height * scale).ceil() as isize);
        let rep = NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            pw,
            ph,
            8,
            4,
            true,
            false,
            NSCalibratedRGBColorSpace,
            0,
            0,
        )?;
        rep.setSize(size);
        let ctx = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)?;
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&ctx));
        img.drawInRect(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(size.width, size.height)));
        ctx.flushGraphics();
        NSGraphicsContext::restoreGraphicsState_class();
        let data = rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())?;
        Some(data.to_vec())
    }
}

#[cfg(not(target_os = "macos"))]
fn render(_: &str, _: f64, _: &str) -> Option<Vec<u8>> {
    None
}

/// The user's system accent colour (System Settings › Appearance), as #rrggbb.
pub fn accent_color() -> Value {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSColor, NSColorSpace};
        let c = NSColor::controlAccentColor();
        if let Some(c) = c.colorUsingColorSpace(&NSColorSpace::sRGBColorSpace()) {
            let to = |x: f64| (x.clamp(0.0, 1.0) * 255.0).round() as u8;
            return Value::String(format!(
                "#{:02x}{:02x}{:02x}",
                to(c.redComponent()),
                to(c.greenComponent()),
                to(c.blueComponent())
            ));
        }
    }
    Value::Null
}

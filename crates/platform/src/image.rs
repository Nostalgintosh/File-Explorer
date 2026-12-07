//! Finder icons and Quick Look thumbnails, as premultiplied RGBA pixels the
//! interface can show without any image decoding.

use block2::RcBlock;

use objc2::AnyThread;
use objc2_app_kit::{
    NSBitmapImageRep, NSCompositingOperation, NSDeviceRGBColorSpace, NSGraphicsContext, NSImage,
    NSImageInterpolation, NSWorkspace,
};
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSError, NSPoint, NSRect, NSSize, NSString};
use objc2_quick_look_thumbnailing::{
    QLThumbnailGenerationRequest, QLThumbnailGenerationRequestRepresentationTypes, QLThumbnailGenerator,
    QLThumbnailRepresentation,
};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

/// Premultiplied RGBA, row-major, `width * height * 4` bytes.
#[derive(Clone)]
pub struct Rgba {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

/// Draw `image` into a fresh `w`×`h` RGBA bitmap and copy the pixels out.
fn render(image: &NSImage, w: usize, h: usize) -> Option<Rgba> {
    if w == 0 || h == 0 {
        return None;
    }
    unsafe {
        let rep = NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            w as isize,
            h as isize,
            8,
            4,
            true,
            false,
            NSDeviceRGBColorSpace,
            (w * 4) as isize,
            32,
        )?;
        rep.setSize(NSSize::new(w as f64, h as f64));
        let ctx = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)?;
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&ctx));
        ctx.setImageInterpolation(NSImageInterpolation::High);
        image.drawInRect_fromRect_operation_fraction(
            NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(w as f64, h as f64)),
            NSRect::ZERO,
            NSCompositingOperation::Copy,
            1.0,
        );
        ctx.flushGraphics();
        NSGraphicsContext::restoreGraphicsState_class();

        let data = rep.bitmapData();
        if data.is_null() {
            return None;
        }
        let stride = rep.bytesPerRow() as usize;
        let mut pixels = Vec::with_capacity(w * h * 4);
        for row in 0..h {
            let line = std::slice::from_raw_parts(data.add(row * stride), w * 4);
            pixels.extend_from_slice(line);
        }
        Some(Rgba { width: w as u32, height: h as u32, pixels })
    }
}

/// The icon Finder shows for `path` (an app's own icon, a volume's), at `px`.
pub fn finder_icon(path: &Path, px: u32) -> Option<Rgba> {
    if !path.exists() {
        return None;
    }
    let ws = NSWorkspace::sharedWorkspace();
    let icon = ws.iconForFile(&NSString::from_str(&path.to_string_lossy()));
    render(&icon, px as usize, px as usize)
}

/// A Quick Look thumbnail no larger than `max_px` on its longer side, or None
/// when there is none or it takes too long (a huge video, a stalled network
/// volume). Blocks, so call it off the UI thread.
pub fn thumbnail(path: &Path, max_px: u32) -> Option<Rgba> {
    let url = super::url_for(path);
    let request = unsafe {
        QLThumbnailGenerationRequest::initWithFileAtURL_size_scale_representationTypes(
            QLThumbnailGenerationRequest::alloc(),
            &url,
            objc2_core_foundation::CGSize::new(max_px as f64, max_px as f64),
            1.0,
            QLThumbnailGenerationRequestRepresentationTypes::Thumbnail,
        )
    };
    let (tx, rx) = mpsc::channel::<Option<Rgba>>();
    let tx = std::sync::Mutex::new(Some(tx));
    let block = RcBlock::new(move |rep: *mut QLThumbnailRepresentation, _err: *mut NSError| {
        let out = unsafe { rep.as_ref() }.and_then(|rep| {
            let cg = unsafe { rep.CGImage() };
            let w = CGImage::width(Some(&cg));
            let h = CGImage::height(Some(&cg));
            let image = NSImage::initWithCGImage_size(NSImage::alloc(), &cg, NSSize::new(w as f64, h as f64));
            render(&image, w, h)
        });
        if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) {
            let _ = tx.send(out);
        }
    });
    let generator = unsafe { QLThumbnailGenerator::sharedGenerator() };
    unsafe { generator.generateBestRepresentationForRequest_completionHandler(&request, &block) };
    match rx.recv_timeout(Duration::from_secs(8)) {
        Ok(out) => out,
        Err(_) => {
            unsafe { generator.cancelRequest(&request) };
            None
        }
    }
}

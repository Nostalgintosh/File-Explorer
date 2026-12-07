// fe_platform.mm — macOS implementation of fe_platform.h.
//
// Objective-C++: Cocoa for the system services, C++ for ownership and string
// handling, a plain C ABI on the outside so C# can P/Invoke it.

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <QuickLookThumbnailing/QuickLookThumbnailing.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

#include <cstdlib>
#include <cstring>
#include <string>

#include "fe_platform.h"

namespace {

/// Hand a std::string across the C boundary; released by fe_platform_free.
char *owned(const std::string &text) {
    char *out = static_cast<char *>(std::malloc(text.size() + 1));
    if (out) std::memcpy(out, text.c_str(), text.size() + 1);
    return out;
}

/// A UTF-8 C string as a file URL, or nil for NULL / empty input.
NSURL *url_for(const char *path) {
    if (!path || !*path) return nil;
    NSString *s = [NSString stringWithUTF8String:path];
    return s ? [NSURL fileURLWithPath:s] : nil;
}

std::string describe(NSError *error, const char *fallback) {
    if (!error) return fallback;
    NSString *text = error.localizedDescription ?: @"";
    return std::string(text.UTF8String ?: fallback);
}

}  // namespace

extern "C" {

void fe_platform_free(void *p) { std::free(p); }

char *fe_platform_trash(const char *path) {
    @autoreleasepool {
        NSURL *url = url_for(path);
        if (!url) return owned("No item was given to move to the Recycle Bin.");
        NSError *error = nil;
        // trashItemAtURL records the original location, so Finder's Put Back works.
        BOOL ok = [NSFileManager.defaultManager trashItemAtURL:url resultingItemURL:nil error:&error];
        return ok ? nullptr : owned(describe(error, "Couldn’t move the item to the Recycle Bin."));
    }
}

bool fe_platform_reveal(const char *path) {
    @autoreleasepool {
        NSURL *url = url_for(path);
        if (!url) return false;
        [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[ url ]];
        return true;
    }
}

char *fe_platform_open(const char *path) {
    @autoreleasepool {
        NSURL *url = url_for(path);
        if (!url) return owned("No item was given to open.");
        if (![NSFileManager.defaultManager fileExistsAtPath:url.path]) {
            return owned(std::string(url.lastPathComponent.UTF8String ?: "This item") +
                         " isn't accessible. It may have been moved or deleted.");
        }
        if (![NSWorkspace.sharedWorkspace URLForApplicationToOpenURL:url]) {
            return owned("There’s no app set to open this kind of file.");
        }
        return [NSWorkspace.sharedWorkspace openURL:url] ? nullptr
                                                         : owned("The file couldn’t be opened.");
    }
}

char *fe_platform_open_terminal(const char *dir) {
    @autoreleasepool {
        NSURL *url = url_for(dir);
        if (!url) return owned("No folder was given.");
        NSURL *terminal = [NSWorkspace.sharedWorkspace
            URLForApplicationWithBundleIdentifier:@"com.apple.Terminal"];
        if (!terminal) return owned("Terminal isn’t installed.");
        // Synchronous by design: the caller is a menu command, and the open
        // either starts or fails immediately.
        __block NSError *failure = nil;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [NSWorkspace.sharedWorkspace openURLs:@[ url ]
                         withApplicationAtURL:terminal
                                configuration:[NSWorkspaceOpenConfiguration configuration]
                            completionHandler:^(NSRunningApplication *, NSError *error) {
                              failure = error;
                              dispatch_semaphore_signal(done);
                            }];
        dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC));
        return failure ? owned(describe(failure, "Couldn’t open Terminal.")) : nullptr;
    }
}

char *fe_platform_trash_dir(void) {
    @autoreleasepool {
        NSURL *trash = [NSFileManager.defaultManager URLForDirectory:NSTrashDirectory
                                                            inDomain:NSUserDomainMask
                                                   appropriateForURL:nil
                                                              create:NO
                                                               error:nil];
        NSString *path = trash.path ?: [NSHomeDirectory() stringByAppendingPathComponent:@".Trash"];
        return owned(path.UTF8String ?: "");
    }
}

unsigned char *fe_platform_thumbnail(const char *path, int max_px, size_t *out_len) {
    if (out_len) *out_len = 0;
    if (!out_len || max_px <= 0) return nullptr;
    @autoreleasepool {
        NSURL *url = url_for(path);
        if (!url) return nullptr;
        // Quick Look renders at max_px in pixels: scale 1 keeps the numbers literal.
        QLThumbnailGenerationRequest *request = [[QLThumbnailGenerationRequest alloc]
              initWithFileAtURL:url
                           size:CGSizeMake(max_px, max_px)
                          scale:1.0
            representationTypes:QLThumbnailGenerationRequestRepresentationTypeThumbnail];
        __block CGImageRef image = nullptr;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [QLThumbnailGenerator.sharedGenerator
            generateBestRepresentationForRequest:request
                               completionHandler:^(QLThumbnailRepresentation *rep, NSError *) {
                                 if (rep.CGImage) image = CGImageRetain(rep.CGImage);
                                 dispatch_semaphore_signal(done);
                               }];
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC)) != 0) {
            // Too slow (a huge video, a stalled network volume): give up quietly.
            [QLThumbnailGenerator.sharedGenerator cancelRequest:request];
            return nullptr;
        }
        if (!image) return nullptr;

        NSMutableData *png = [NSMutableData data];
        CGImageDestinationRef dest = CGImageDestinationCreateWithData(
            (__bridge CFMutableDataRef)png, (__bridge CFStringRef)UTTypePNG.identifier, 1, nullptr);
        bool ok = false;
        if (dest) {
            CGImageDestinationAddImage(dest, image, nullptr);
            ok = CGImageDestinationFinalize(dest);
            CFRelease(dest);
        }
        CGImageRelease(image);
        if (!ok || png.length == 0) return nullptr;

        auto *bytes = static_cast<unsigned char *>(std::malloc(png.length));
        if (!bytes) return nullptr;
        std::memcpy(bytes, png.bytes, png.length);
        *out_len = png.length;
        return bytes;
    }
}

}  // extern "C"

unsigned char *fe_platform_icon(const char *path, int px, size_t *out_len) {
    if (out_len) *out_len = 0;
    if (!path || !out_len || px <= 0) return nullptr;
    @autoreleasepool {
        NSString *p = [NSString stringWithUTF8String:path];
        if (!p || ![[NSFileManager defaultManager] fileExistsAtPath:p]) return nullptr;
        NSImage *icon = [[NSWorkspace sharedWorkspace] iconForFile:p];
        if (!icon) return nullptr;

        // Draw at exactly px×px, so the best representation is picked for the size.
        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:nullptr pixelsWide:px pixelsHigh:px bitsPerSample:8
                     samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace
                         bytesPerRow:0 bitsPerPixel:0];
        if (!rep) return nullptr;
        rep.size = NSMakeSize(px, px);
        NSGraphicsContext *ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        if (!ctx) return nullptr;
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:ctx];
        ctx.imageInterpolation = NSImageInterpolationHigh;
        [icon drawInRect:NSMakeRect(0, 0, px, px) fromRect:NSZeroRect operation:NSCompositingOperationCopy fraction:1.0];
        [NSGraphicsContext restoreGraphicsState];

        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (png.length == 0) return nullptr;
        auto *bytes = static_cast<unsigned char *>(std::malloc(png.length));
        if (!bytes) return nullptr;
        std::memcpy(bytes, png.bytes, png.length);
        *out_len = png.length;
        return bytes;
    }
}

/*
 * fe_platform.h — File Explorer platform layer, C ABI.
 *
 * The parts of a file manager only the operating system can do: the system
 * Trash (with Put Back), revealing an item in Finder, opening a file with its
 * default application, and the Trash folder's location.
 *
 * macOS implementation: native/platform/macos/fe_platform.mm (Objective-C++).
 *
 *   - Strings in and out are NUL-terminated UTF-8.
 *   - Functions returning char* return NULL on success, or an error sentence
 *     the caller owns and releases with fe_platform_free(). fe_platform_trash_dir
 *     returns a path the caller frees the same way.
 */
#ifndef FE_PLATFORM_H
#define FE_PLATFORM_H

#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

void fe_platform_free(void *p);

/* Move one item to the Trash. Finder's Put Back works afterwards.
 * NULL on success, else an error sentence. */
char *fe_platform_trash(const char *path);

/* Open a Finder window with the item selected. */
bool fe_platform_reveal(const char *path);

/* Open with the default application (or descend, for a package like .app).
 * NULL on success, else an error sentence. */
char *fe_platform_open(const char *path);

/* Open a folder in Terminal. NULL on success, else an error sentence. */
char *fe_platform_open_terminal(const char *dir);

/* The current user's Trash folder (~/.Trash). Free with fe_platform_free. */
char *fe_platform_trash_dir(void);

/* A Quick Look thumbnail of any file (PDF, video, document, image…) as PNG
 * bytes no larger than max_px on either side. Blocks for up to a few seconds,
 * so call it off the UI thread. NULL when there is no thumbnail; otherwise
 * *out_len is the byte count and the caller frees the buffer with
 * fe_platform_free. */
unsigned char *fe_platform_thumbnail(const char *path, int max_px, size_t *out_len);

/* The icon Finder shows for a file, folder or app bundle (an .app's own icon),
 * px pixels square, as PNG. NULL with *out_len = 0 if the path doesn't exist.
 * Free with fe_platform_free. Safe to call from any thread. */
unsigned char *fe_platform_icon(const char *path, int px, size_t *out_len);

#ifdef __cplusplus
}
#endif

#endif /* FE_PLATFORM_H */

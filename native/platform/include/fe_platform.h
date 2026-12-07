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

#ifdef __cplusplus
extern "C" {
#endif

void fe_platform_free(char *s);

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

#ifdef __cplusplus
}
#endif

#endif /* FE_PLATFORM_H */

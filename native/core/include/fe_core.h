/*
 * fe_core.h — File Explorer core, C ABI.
 *
 * Implemented in Rust (native/core/src/ffi.rs). Usable from C, C++ and C#.
 *
 *   - Strings in and out are NUL-terminated UTF-8.
 *   - Every char* returned is a JSON document the caller owns; release it
 *     with fe_string_free(). NULL is never returned.
 *   - Failure is {"ok":false,"error":"<sentence for the user>"}.
 *   - "paths_json" arguments are JSON arrays of path strings.
 *   - Long operations take a token from fe_cancel_token_new(); fe_cancel()
 *     stops them from any thread.
 */
#ifndef FE_CORE_H
#define FE_CORE_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Library version, e.g. "0.1.0". Static; do not free. */
const char *fe_version(void);
void fe_string_free(char *s);

/* Cancellation. */
uint64_t fe_cancel_token_new(void);
void fe_cancel(uint64_t token);
void fe_cancel_token_free(uint64_t token);

/* Reading.
 * fe_list_dir  -> {"ok","path","entries":[Entry…]} | {"ok":false,"error","code"}
 * fe_stat      -> {"ok","entry":Entry}
 * fe_folder_size -> {"ok","bytes","files","folders","truncated","cancelled"}
 * Entry = {name,path,isDir,isLink,hidden,size,mtime,birthtime,atime,ext,broken}
 * (times are epoch milliseconds). */
char *fe_list_dir(const char *dir, bool show_hidden);
char *fe_stat(const char *path);
char *fe_folder_size(const char *dir, uint64_t cancel_token);

/* Writing. Each returns {"ok","path"} with the path actually used. */
char *fe_create_folder(const char *parent, const char *name);
char *fe_create_file(const char *parent, const char *name);
char *fe_rename(const char *path, const char *new_name);
char *fe_create_shortcut(const char *target, const char *dest_dir);
char *fe_compress(const char *paths_json, const char *dest_dir);
char *fe_extract(const char *archive, const char *dest_dir /* NULL = beside it */);
char *fe_unique_path(const char *dir, const char *name, bool is_dir);

/* {"ok","results":[{src,ok,path?,error?}]} */
char *fe_delete_permanently(const char *paths_json);

/* Copy (mode 0) or move (mode 1). Blocks; call from a worker thread.
 * progress may be NULL; it is called at most every 80 ms and once at the end
 * with finished = true.
 * -> {"ok","cancelled","results":[{src,ok,path?,error?,unchanged?}]} */
typedef void (*fe_progress_fn)(uint64_t done, uint64_t total, uint32_t index,
                               uint32_t count, const char *name, bool finished,
                               void *context);
char *fe_transfer(uint32_t mode, const char *paths_json, const char *dest_dir,
                  fe_progress_fn progress, void *context, uint64_t cancel_token);

/* Home page. State lives in <store_dir>/home.json (created on first write).
 * A HomeEntry is an Entry plus "activity" ("You opened this"…) and
 * "accessed" (epoch ms).
 * fe_home_recents / fe_home_favorites -> {"ok","entries":[HomeEntry]}
 * fe_home_toggle_favorite / fe_home_is_favorite -> {"ok","favorite"}
 * fe_home_push_recent (action "opened" or "edited") / fe_home_clear_recents -> {"ok"} */
char *fe_home_recents(const char *store_dir, const char *home, uint32_t limit);
char *fe_home_favorites(const char *store_dir);
char *fe_home_push_recent(const char *store_dir, const char *path, const char *action);
char *fe_home_toggle_favorite(const char *store_dir, const char *path);
char *fe_home_is_favorite(const char *store_dir, const char *path);
char *fe_home_clear_recents(const char *store_dir);

/* null if acceptable, otherwise a JSON string with the reason. */
char *fe_validate_name(const char *name);

#ifdef __cplusplus
}
#endif

#endif /* FE_CORE_H */

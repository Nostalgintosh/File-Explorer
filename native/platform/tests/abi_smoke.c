/*
 * abi_smoke.c — exercises both C ABIs from plain C, the way any C or C++
 * client would. Built and run by `ctest` (see ../CMakeLists.txt).
 *
 * Creates a scratch folder, makes a folder in it through the Rust core, lists
 * it, renames, optionally trashes through the platform layer, and checks every
 * answer.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "fe_core.h"
#include "fe_platform.h"

static int failures = 0;

#define CHECK(cond, what)                                   \
    do {                                                    \
        if (cond) {                                         \
            printf("ok   %s\n", what);                      \
        } else {                                            \
            printf("FAIL %s\n", what);                      \
            failures++;                                     \
        }                                                   \
    } while (0)

/* JSON results are checked by substring: enough for a smoke test. */
static int has(char *json, const char *needle) {
    int found = json && strstr(json, needle) != NULL;
    fe_string_free(json);
    return found;
}

int main(void) {
    char dir[] = "/tmp/fe-abi-XXXXXX";
    if (!mkdtemp(dir)) {
        perror("mkdtemp");
        return 1;
    }
    printf("core %s, scratch %s\n", fe_version(), dir);

    CHECK(has(fe_create_folder(dir, "Reports"), "\"ok\":true"), "create folder");
    CHECK(has(fe_create_folder(dir, "Reports"), "Reports (2)"), "collision naming");
    CHECK(has(fe_list_dir(dir, false), "\"name\":\"Reports\""), "list folder");
    CHECK(has(fe_create_folder(dir, "a:b"), "\"ok\":false"), "illegal name refused");

    char from[512];
    snprintf(from, sizeof from, "%s/Reports (2)", dir);
    CHECK(has(fe_rename(from, "Archive"), "/Archive\""), "rename");

    /* Trashing puts a real item in the user's Trash, so it only runs when asked:
     * FE_TEST_TRASH=1 ctest. The item is named so it's easy to spot and empty. */
    if (getenv("FE_TEST_TRASH")) {
        char victim[512];
        snprintf(victim, sizeof victim, "%s/File Explorer ABI test (safe to delete)", dir);
        char *made = fe_create_folder(dir, "File Explorer ABI test (safe to delete)");
        fe_string_free(made);
        char *trash_error = fe_platform_trash(victim);
        CHECK(trash_error == NULL, "move to Trash");
        if (trash_error) printf("     %s\n", trash_error);
        fe_platform_free(trash_error);
        CHECK(access(victim, F_OK) != 0, "item gone after Trash");
    } else {
        printf("skip move to Trash (set FE_TEST_TRASH=1 to run it)\n");
    }

    char *trash = fe_platform_trash_dir();
    CHECK(trash && strstr(trash, ".Trash") != NULL, "Trash location");
    fe_platform_free(trash);

    size_t png_len = 0;
    unsigned char *png = fe_platform_thumbnail(__FILE__, 128, &png_len);
    CHECK(png && png_len > 8 && memcmp(png, "\x89PNG", 4) == 0, "Quick Look thumbnail is a PNG");
    fe_platform_free(png);
    CHECK(fe_platform_thumbnail("/definitely/not/here.txt", 128, &png_len) == NULL && png_len == 0,
          "no thumbnail for a missing file");

    png = fe_platform_icon("/Applications", 64, &png_len);
    CHECK(png && png_len > 8 && memcmp(png, "\x89PNG", 4) == 0, "Finder icon is a PNG");
    fe_platform_free(png);
    CHECK(fe_platform_icon("/definitely/not/here", 64, &png_len) == NULL && png_len == 0,
          "no icon for a missing path");

    char *missing = fe_platform_open("/definitely/not/here.txt");
    CHECK(missing && strstr(missing, "isn't accessible") != NULL, "open reports a missing file");
    fe_platform_free(missing);

    /* Clean up: what's left in the scratch folder goes permanently. */
    char json[600];
    snprintf(json, sizeof json, "[\"%s\"]", dir);
    CHECK(has(fe_delete_permanently(json), "\"ok\":true"), "permanent delete");

    printf(failures ? "%d failure(s)\n" : "all passed\n", failures);
    return failures ? 1 : 0;
}

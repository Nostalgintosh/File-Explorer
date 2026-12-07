/*
 * launcher.c — the universal executable at File Explorer.app/Contents/MacOS.
 *
 * A self-contained .NET app carries its own runtime, and that runtime is built
 * for one CPU. The bundle therefore holds two copies of the C# interface, one
 * per architecture:
 *
 *   Contents/MacOS/FileExplorer        this launcher (arm64 + x86_64)
 *   Contents/MacOS/arm64/…             .NET runtime + app for Apple silicon
 *   Contents/MacOS/x64/…               .NET runtime + app for Intel
 *
 * macOS runs the launcher's slice that matches the machine (or the Intel slice
 * under Rosetta, if the user asked for that). The launcher then hosts that
 * slice's .NET runtime in this same process through hostfxr, the documented
 * .NET hosting API, instead of exec'ing another binary: the process stays the
 * bundle's main executable, so the Dock, privacy prompts and Info.plist all
 * see one ordinary app.
 */
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(__aarch64__) || defined(__arm64__)
#define FE_ARCH_DIR "arm64"
#elif defined(__x86_64__)
#define FE_ARCH_DIR "x64"
#else
#error "unsupported architecture"
#endif

#define FE_APP_DLL "FileExplorer.dll"

/* From the .NET hosting headers (hostfxr.h), which are not installed with the SDK. */
typedef void *hostfxr_handle;
struct hostfxr_initialize_parameters {
    size_t size;
    const char *host_path;
    const char *dotnet_root;
};
typedef int32_t (*hostfxr_initialize_for_dotnet_command_line_fn)(
    int argc, const char **argv, const struct hostfxr_initialize_parameters *parameters,
    hostfxr_handle *host_context_handle);
typedef int32_t (*hostfxr_run_app_fn)(const hostfxr_handle host_context_handle);
typedef int32_t (*hostfxr_close_fn)(const hostfxr_handle host_context_handle);

/* Say why we couldn't start, in a dialog (a Finder launch has no terminal) and on stderr. */
static int fail(const char *detail) {
    fprintf(stderr, "File Explorer can't start: %s\n", detail);
    CFStringRef text = CFStringCreateWithCString(NULL, detail, kCFStringEncodingUTF8);
    CFUserNotificationDisplayAlert(0, kCFUserNotificationStopAlertLevel, NULL, NULL, NULL,
                                   CFSTR("File Explorer can’t start"), text, NULL, NULL, NULL, NULL);
    if (text) CFRelease(text);
    return 1;
}

int main(int argc, char **argv) {
    char exe[PATH_MAX], self[PATH_MAX];
    uint32_t size = sizeof exe;
    if (_NSGetExecutablePath(exe, &size) != 0 || !realpath(exe, self)) return fail("Couldn't find the app's location.");

    char *slash = strrchr(self, '/');
    if (!slash) return fail("Couldn't find the app's location.");
    char root[PATH_MAX], hostfxr[PATH_MAX], app[PATH_MAX], message[PATH_MAX + 128];
    snprintf(root, sizeof root, "%.*s/" FE_ARCH_DIR, (int)(slash - self), self);
    snprintf(hostfxr, sizeof hostfxr, "%s/libhostfxr.dylib", root);
    snprintf(app, sizeof app, "%s/" FE_APP_DLL, root);

    void *fxr = dlopen(hostfxr, RTLD_NOW | RTLD_LOCAL);
    if (!fxr) {
        snprintf(message, sizeof message, "The %s part of the app is missing or damaged (%s). Download File Explorer again.",
                 FE_ARCH_DIR, dlerror());
        return fail(message);
    }
    hostfxr_initialize_for_dotnet_command_line_fn init =
        (hostfxr_initialize_for_dotnet_command_line_fn)dlsym(fxr, "hostfxr_initialize_for_dotnet_command_line");
    hostfxr_run_app_fn run = (hostfxr_run_app_fn)dlsym(fxr, "hostfxr_run_app");
    hostfxr_close_fn close_host = (hostfxr_close_fn)dlsym(fxr, "hostfxr_close");
    if (!init || !run || !close_host) return fail("The bundled .NET runtime is incomplete. Download File Explorer again.");

    /* argv[0] becomes the app assembly; the user's arguments (a folder to open) follow. */
    const char **args = calloc((size_t)argc + 1, sizeof *args);
    if (!args) return fail("Out of memory.");
    args[0] = app;
    for (int i = 1; i < argc; i++) args[i] = argv[i];

    struct hostfxr_initialize_parameters parameters = {sizeof parameters, self, root};
    hostfxr_handle host = NULL;
    int32_t rc = init(argc, args, &parameters, &host);
    if (rc < 0 || !host) {
        snprintf(message, sizeof message, "The .NET runtime didn't start (error 0x%08x).", (unsigned)rc);
        return fail(message);
    }
    rc = run(host);
    close_host(host);
    free(args);
    return rc;
}

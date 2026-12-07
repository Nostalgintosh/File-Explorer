using System.Runtime.InteropServices;

namespace FileExplorer.Native;

/// <summary>
/// The macOS platform layer (native/platform, Objective-C++ behind a C ABI):
/// Trash with Put Back, Reveal in Finder, open with the default app, Terminal.
/// </summary>
public static partial class Platform
{
    private const string Lib = "fe_platform";

    [LibraryImport(Lib)] private static partial void fe_platform_free(IntPtr s);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] private static partial IntPtr fe_platform_trash(string path);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    [return: MarshalAs(UnmanagedType.U1)]
    private static partial bool fe_platform_reveal(string path);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] private static partial IntPtr fe_platform_open(string path);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] private static partial IntPtr fe_platform_open_terminal(string dir);
    [LibraryImport(Lib)] private static partial IntPtr fe_platform_trash_dir();

    /// <summary>NULL means success; anything else is an error sentence to show.</summary>
    private static string? Error(IntPtr p)
    {
        if (p == IntPtr.Zero) return null;
        try { return Marshal.PtrToStringUTF8(p); }
        finally { fe_platform_free(p); }
    }

    public static string? Trash(string path) => Error(fe_platform_trash(path));
    public static bool Reveal(string path) => fe_platform_reveal(path);
    public static string? Open(string path) => Error(fe_platform_open(path));
    public static string? OpenTerminal(string dir) => Error(fe_platform_open_terminal(dir));

    public static string TrashDir
    {
        get
        {
            var p = fe_platform_trash_dir();
            try { return Marshal.PtrToStringUTF8(p) ?? ""; }
            finally { fe_platform_free(p); }
        }
    }
}

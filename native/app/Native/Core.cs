using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace FileExplorer.Native;

/// <summary>An item in a folder, as the Rust core reports it (fe_core.h).</summary>
public sealed record Entry(
    string Name,
    string Path,
    bool IsDir,
    bool IsLink,
    bool Hidden,
    ulong Size,
    double Mtime,
    double Birthtime,
    double Atime,
    string Ext,
    bool Broken)
{
    public DateTime Modified => DateTimeOffset.FromUnixTimeMilliseconds((long)Mtime).LocalDateTime;
    public DateTime Created => DateTimeOffset.FromUnixTimeMilliseconds((long)Birthtime).LocalDateTime;
}

public sealed record Listing(bool Ok, string Path, List<Entry> Entries, string? Error, string? Code);
public sealed record PathResult(bool Ok, string? Path, string? Error);
public sealed record ItemResult(string Src, bool Ok, string? Path, string? Error, bool Unchanged);
public sealed record TransferResult(bool Ok, List<ItemResult> Results, bool Cancelled, string? Error);
public sealed record FolderSize(bool Ok, ulong Bytes, ulong Files, ulong Folders, bool Truncated, bool Cancelled, string? Error);
public sealed record StatResult(bool Ok, Entry? Entry, string? Error);

/// <summary>An item on the Home page: the entry plus what you last did with it.</summary>
public sealed record HomeEntry(
    string Name, string Path, bool IsDir, bool IsLink, bool Hidden, ulong Size,
    double Mtime, double Birthtime, double Atime, string Ext, bool Broken,
    string Activity, double Accessed)
{
    public Entry Entry => new(Name, Path, IsDir, IsLink, Hidden, Size, Mtime, Birthtime, Atime, Ext, Broken);
}

public sealed record HomeList(bool Ok, List<HomeEntry>? Entries, string? Error);
public sealed record FavoriteResult(bool Ok, bool Favorite, string? Error);
public sealed record OkResult(bool Ok, string? Error);

public readonly record struct TransferProgress(ulong Done, ulong Total, uint Index, uint Count, string Name, bool Finished);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(Listing))]
[JsonSerializable(typeof(PathResult))]
[JsonSerializable(typeof(TransferResult))]
[JsonSerializable(typeof(FolderSize))]
[JsonSerializable(typeof(StatResult))]
[JsonSerializable(typeof(HomeList))]
[JsonSerializable(typeof(FavoriteResult))]
[JsonSerializable(typeof(OkResult))]
[JsonSerializable(typeof(string[]))]
internal partial class CoreJson : JsonSerializerContext;

/// <summary>
/// The Rust core, through its C ABI. Every call returns JSON owned by the
/// core; it is parsed here and released with fe_string_free.
/// </summary>
public static unsafe partial class Core
{
    private const string Lib = "fe_core";

    [LibraryImport(Lib)] private static partial IntPtr fe_version();
    [LibraryImport(Lib)] private static partial void fe_string_free(IntPtr s);
    [LibraryImport(Lib)] private static partial ulong fe_cancel_token_new();
    [LibraryImport(Lib)] private static partial void fe_cancel(ulong token);
    [LibraryImport(Lib)] private static partial void fe_cancel_token_free(ulong token);

    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_list_dir(string dir, [MarshalAs(UnmanagedType.U1)] bool showHidden);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_stat(string path);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_folder_size(string dir, ulong token);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_create_folder(string parent, string name);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_create_file(string parent, string name);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_rename(string path, string newName);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_create_shortcut(string target, string destDir);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_compress(string pathsJson, string destDir);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_extract(string archive, string? destDir);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_delete_permanently(string pathsJson);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_transfer(
        uint mode, string pathsJson, string destDir,
        delegate* unmanaged[Cdecl]<ulong, ulong, uint, uint, IntPtr, byte, IntPtr, void> progress,
        IntPtr context, ulong token);

    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_home_recents(string storeDir, string home, uint limit);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_home_favorites(string storeDir);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_home_push_recent(string storeDir, string path, string action);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_home_toggle_favorite(string storeDir, string path);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_home_is_favorite(string storeDir, string path);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)]
    private static partial IntPtr fe_home_clear_recents(string storeDir);

    public static string Version => Marshal.PtrToStringUTF8(fe_version()) ?? "?";

    private static T Take<T>(IntPtr json, System.Text.Json.Serialization.Metadata.JsonTypeInfo<T> type)
    {
        try
        {
            var text = Marshal.PtrToStringUTF8(json) ?? "{}";
            return JsonSerializer.Deserialize(text, type)!;
        }
        finally
        {
            fe_string_free(json);
        }
    }

    private static string PathsJson(IEnumerable<string> paths) =>
        JsonSerializer.Serialize(paths.ToArray(), CoreJson.Default.StringArray);

    public static Listing ListDir(string dir, bool showHidden) => Take(fe_list_dir(dir, showHidden), CoreJson.Default.Listing);
    public static StatResult Stat(string path) => Take(fe_stat(path), CoreJson.Default.StatResult);
    public static PathResult CreateFolder(string parent, string name) => Take(fe_create_folder(parent, name), CoreJson.Default.PathResult);
    public static PathResult CreateFile(string parent, string name) => Take(fe_create_file(parent, name), CoreJson.Default.PathResult);
    public static PathResult Rename(string path, string newName) => Take(fe_rename(path, newName), CoreJson.Default.PathResult);
    public static PathResult CreateShortcut(string target, string destDir) => Take(fe_create_shortcut(target, destDir), CoreJson.Default.PathResult);
    public static PathResult Compress(IEnumerable<string> paths, string destDir) => Take(fe_compress(PathsJson(paths), destDir), CoreJson.Default.PathResult);
    public static PathResult Extract(string archive, string? destDir = null) => Take(fe_extract(archive, destDir), CoreJson.Default.PathResult);
    public static TransferResult DeletePermanently(IEnumerable<string> paths) => Take(fe_delete_permanently(PathsJson(paths)), CoreJson.Default.TransferResult);

    /// <summary>The Home page's recents and favorites (home.json in the app's support folder).</summary>
    public static class Home
    {
        public static readonly string StoreDir = System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "File Explorer (Native Preview)");
        private static string UserHome => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

        public static List<HomeEntry> Recents(int limit = 40) =>
            Take(fe_home_recents(StoreDir, UserHome, (uint)limit), CoreJson.Default.HomeList).Entries ?? [];
        public static List<HomeEntry> Favorites() =>
            Take(fe_home_favorites(StoreDir), CoreJson.Default.HomeList).Entries ?? [];
        /// <summary>Best-effort: Home just won't list it if this fails.</summary>
        public static void PushRecent(string path, bool edited = false) =>
            Take(fe_home_push_recent(StoreDir, path, edited ? "edited" : "opened"), CoreJson.Default.OkResult);
        public static FavoriteResult ToggleFavorite(string path) =>
            Take(fe_home_toggle_favorite(StoreDir, path), CoreJson.Default.FavoriteResult);
        public static bool IsFavorite(string path) =>
            Take(fe_home_is_favorite(StoreDir, path), CoreJson.Default.FavoriteResult).Favorite;
        public static OkResult ClearRecents() =>
            Take(fe_home_clear_recents(StoreDir), CoreJson.Default.OkResult);
    }

    /// <summary>A cancellable job: Cancel() from any thread stops it.</summary>
    public sealed class Job : IDisposable
    {
        internal ulong Token { get; } = fe_cancel_token_new();
        public void Cancel() => fe_cancel(Token);
        public void Dispose() => fe_cancel_token_free(Token);
    }

    public static Task<FolderSize> FolderSizeAsync(string dir, Job job) =>
        Task.Run(() => Take(fe_folder_size(dir, job.Token), CoreJson.Default.FolderSize));

    /// <summary>Copy or move on a worker thread, reporting progress via <paramref name="progress"/>.</summary>
    public static Task<TransferResult> TransferAsync(bool move, IReadOnlyList<string> sources, string destDir, Job job, IProgress<TransferProgress>? progress)
    {
        return Task.Run(() =>
        {
            var handle = GCHandle.Alloc(progress);
            try
            {
                var json = fe_transfer(move ? 1u : 0u, PathsJson(sources), destDir, &OnProgress, GCHandle.ToIntPtr(handle), job.Token);
                return Take(json, CoreJson.Default.TransferResult);
            }
            finally
            {
                handle.Free();
            }
        });
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static void OnProgress(ulong done, ulong total, uint index, uint count, IntPtr name, byte finished, IntPtr context)
    {
        if (GCHandle.FromIntPtr(context).Target is IProgress<TransferProgress> sink)
        {
            sink.Report(new TransferProgress(done, total, index, count, Marshal.PtrToStringUTF8(name) ?? "", finished != 0));
        }
    }
}

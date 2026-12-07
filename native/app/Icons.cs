using Avalonia.Media.Imaging;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>
/// The Windows 11 icon set, read from the 32px tier copied beside the
/// executable (icons/…). Missing icons fall back to nothing rather than
/// failing: a source checkout without generated icons still runs.
/// </summary>
public static class Icons
{
    private static readonly string Root = Path.Combine(AppContext.BaseDirectory, "icons");
    private static readonly Dictionary<string, Bitmap?> Cache = new();

    /// <summary>An icon by pack path, e.g. "folders/folder" or "files/image".</summary>
    public static Bitmap? Get(string key)
    {
        lock (Cache)
        {
            if (Cache.TryGetValue(key, out var hit)) return hit;
            Bitmap? bitmap = null;
            var file = Path.Combine(Root, key + ".32.png");
            try
            {
                if (File.Exists(file)) bitmap = new Bitmap(file);
            }
            catch
            {
                // A bad icon must never stop a folder from listing.
            }
            Cache[key] = bitmap;
            return bitmap;
        }
    }

    public static Bitmap? For(Entry e) => Get(Formatting.Family(e) switch
    {
        "folder" => "folders/folder",
        "image" => "files/image",
        "audio" => "files/audio",
        "video" => "files/media",
        "archive" => "folders/compress",
        "document" => "files/document",
        "code" => "files/configuration",
        "program" => "files/generic",
        _ => "files/generic",
    });

    /// <summary>The navigation pane's icon for a known folder.</summary>
    public static Bitmap? ForPlace(string kind) => Get(kind switch
    {
        "desktop" => "folders/desktop",
        "documents" => "folders/documents",
        "downloads" => "folders/downloads",
        "pictures" => "folders/pictures",
        "music" => "folders/music",
        "videos" => "folders/videos",
        "trash" => "files/delete",
        _ => "folders/folder",
    });
}

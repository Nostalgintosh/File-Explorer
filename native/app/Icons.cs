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
    public static Bitmap? Get(string key) => Load(key, ".32.png");

    /// <summary>The 256px tier, for the preview pane. Falls back to the 32px icon.</summary>
    public static Bitmap? Large(string key) => Load(key, ".png") ?? Get(key);

    public static Bitmap? LargeFor(Entry e) => Large(KeyFor(e));

    private static Bitmap? Load(string key, string suffix)
    {
        var id = key + suffix;
        lock (Cache)
        {
            if (Cache.TryGetValue(id, out var hit)) return hit;
            Bitmap? bitmap = null;
            var file = Path.Combine(Root, id);
            try
            {
                if (File.Exists(file)) bitmap = new Bitmap(file);
            }
            catch
            {
                // A bad icon must never stop a folder from listing.
            }
            Cache[id] = bitmap;
            return bitmap;
        }
    }

    public static Bitmap? For(Entry e) => Get(KeyFor(e));

    private static string KeyFor(Entry e) => Formatting.Family(e) switch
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
    };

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

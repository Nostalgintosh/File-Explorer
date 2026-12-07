using Avalonia.Media.Imaging;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>
/// The Windows 11 icon set, read from the copy of assets/icons beside the
/// executable (icons/…): the 32px tier for lists, the 256px tier for previews. Missing icons fall back to nothing rather than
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

    /// <summary>
    /// The pack path for an entry, by the Electron build's own tables
    /// (Generated/FileIconMap.g.cs): special folder names, whole file names,
    /// then extensions, with a sensible default for each kind.
    /// </summary>
    public static string KeyFor(Entry e)
    {
        var lower = e.Name.ToLowerInvariant();
        if (e.IsDir)
        {
            if (lower.EndsWith(".app")) return "files/windowprogram";
            return FileIconMap.Folders.GetValueOrDefault(lower, "folders/folder");
        }
        return FileIconMap.Names.GetValueOrDefault(lower)
            ?? FileIconMap.Extensions.GetValueOrDefault(e.Ext)
            ?? "files/generic";
    }

    private static readonly Dictionary<string, Bitmap?> Finder = new();

    /// <summary>
    /// The icon Finder shows for <paramref name="path"/> (an app's own icon, say),
    /// from the platform layer; null if there's nothing there.
    /// </summary>
    public static Bitmap? FromFinder(string path, int px = 32)
    {
        var id = $"{path}@{px}";
        lock (Finder)
        {
            if (Finder.TryGetValue(id, out var hit)) return hit;
            Bitmap? bitmap = null;
            try
            {
                if (Platform.FinderIcon(path, px) is { } png) bitmap = new Bitmap(new MemoryStream(png));
            }
            catch
            {
                // No icon is fine: callers fall back to the pack.
            }
            Finder[id] = bitmap;
            return bitmap;
        }
    }

    /// <summary>The navigation pane's icon for a known folder.</summary>
    public static Bitmap? ForPlace(string kind) => Get(kind switch
    {
        "desktop" => "folders/desktop",
        "documents" => "folders/documents",
        "downloads" => "folders/downloads",
        "pictures" => "folders/pictures",
        "music" => "folders/music",
        "videos" => "folders/videos",
        "trash" => "objects/recyclebinempty",
        _ => "folders/folder",
    });
}

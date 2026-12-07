using System.Text.Json;
using System.Text.Json.Serialization;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>
/// View choices that outlast a session: theme, sort, hidden items, preview pane.
/// Kept in settings.json beside Home's home.json; a missing or unreadable file
/// means the defaults, and a write that fails is ignored (it's only a preference).
/// </summary>
public sealed class Settings
{
    /// <summary>"system", "light" or "dark".</summary>
    public string Theme { get; set; } = "system";
    /// <summary>"name", "dateModified", "type" or "size".</summary>
    public string SortKey { get; set; } = "name";
    public bool SortAscending { get; set; } = true;
    public bool ShowHidden { get; set; }
    public bool PreviewPane { get; set; }

    private static readonly string File = Path.Combine(Core.Home.StoreDir, "settings.json");

    public static Settings Load()
    {
        try
        {
            if (System.IO.File.Exists(File))
                return JsonSerializer.Deserialize(System.IO.File.ReadAllText(File), SettingsJson.Default.Settings) ?? new();
        }
        catch
        {
            // Unreadable: start from the defaults.
        }
        return new();
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Core.Home.StoreDir);
            var tmp = File + ".tmp";
            System.IO.File.WriteAllText(tmp, JsonSerializer.Serialize(this, SettingsJson.Default.Settings));
            System.IO.File.Move(tmp, File, overwrite: true);
        }
        catch
        {
            // A preference that didn't save isn't worth interrupting anyone for.
        }
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, WriteIndented = true)]
[JsonSerializable(typeof(Settings))]
internal partial class SettingsJson : JsonSerializerContext;

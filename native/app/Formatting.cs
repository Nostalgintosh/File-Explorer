using System.Globalization;
using System.Text.RegularExpressions;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>
/// Explorer's exact strings, matching src/renderer/js/util.js and fileicons.js
/// so both front ends read the same.
/// </summary>
public static partial class Formatting
{
    private static readonly string[] Units = ["bytes", "KB", "MB", "GB", "TB", "PB"];

    /// <summary>"0 bytes", "812 bytes", "1,506 KB", "4.26 MB", "12.5 GB".</summary>
    public static string Size(ulong bytes)
    {
        if (bytes == 0) return "0 bytes";
        if (bytes < 1024) return $"{bytes} bytes";
        double value = bytes / 1024.0;
        int unit = 1;
        while (value >= 1024 && unit < Units.Length - 1)
        {
            value /= 1024;
            unit++;
        }
        if (unit == 1) return $"{Math.Ceiling(value).ToString("N0", CultureInfo.CurrentCulture)} KB";
        string format = value >= 100 ? "F0" : value >= 10 ? "F1" : "F2";
        return $"{value.ToString(format, CultureInfo.CurrentCulture)} {Units[unit]}";
    }

    public static string Bytes(ulong bytes) => $"{bytes.ToString("N0", CultureInfo.CurrentCulture)} bytes";

    /// <summary>Explorer's date column: M/D/YYYY h:mm AM/PM.</summary>
    public static string Date(double ms) =>
        ms <= 0 ? "" : DateTimeOffset.FromUnixTimeMilliseconds((long)ms).LocalDateTime.ToString("M/d/yyyy h:mm tt", CultureInfo.InvariantCulture);

    public static string Items(int n) => n == 1 ? "1 item" : $"{n.ToString("N0", CultureInfo.CurrentCulture)} items";

    private static readonly Dictionary<string, string> KindNames = new()
    {
        ["docx"] = "Microsoft Word Document", ["doc"] = "Microsoft Word 97-2003 Document",
        ["xlsx"] = "Microsoft Excel Worksheet", ["xls"] = "Microsoft Excel 97-2003 Worksheet",
        ["pptx"] = "Microsoft PowerPoint Presentation", ["ppt"] = "Microsoft PowerPoint 97-2003 Presentation",
        ["pdf"] = "PDF Document", ["txt"] = "Text Document", ["md"] = "Markdown Document",
        ["rtf"] = "Rich Text Document", ["csv"] = "Comma Separated Values File",
        ["png"] = "PNG Image", ["jpg"] = "JPEG Image", ["jpeg"] = "JPEG Image", ["gif"] = "GIF Image",
        ["webp"] = "WebP Image", ["bmp"] = "Bitmap Image", ["svg"] = "SVG Image", ["ico"] = "Icon",
        ["heic"] = "HEIF Image", ["tiff"] = "TIFF Image", ["tif"] = "TIFF Image", ["avif"] = "AVIF Image",
        ["mp3"] = "MP3 Audio", ["wav"] = "Wave Audio", ["flac"] = "FLAC Audio", ["m4a"] = "MPEG-4 Audio",
        ["aac"] = "AAC Audio", ["ogg"] = "OGG Audio",
        ["mp4"] = "MP4 Video", ["mov"] = "QuickTime Movie", ["mkv"] = "Matroska Video",
        ["avi"] = "AVI Video", ["webm"] = "WebM Video", ["m4v"] = "MPEG-4 Video",
        ["zip"] = "Compressed (zipped) Folder", ["rar"] = "RAR Archive", ["7z"] = "7-Zip Archive",
        ["tar"] = "TAR Archive", ["gz"] = "GZip Archive", ["dmg"] = "Apple Disk Image", ["iso"] = "Disc Image File",
        ["exe"] = "Application", ["app"] = "Application", ["msi"] = "Windows Installer Package",
        ["dll"] = "Application Extension", ["sh"] = "Shell Script", ["ps1"] = "PowerShell Script",
        ["bat"] = "Windows Batch File", ["py"] = "Python Source File", ["js"] = "JavaScript File",
        ["ts"] = "TypeScript File", ["json"] = "JSON Source File", ["html"] = "HTML Document",
        ["css"] = "Cascading Style Sheet", ["xml"] = "XML Document", ["yaml"] = "YAML Document",
        ["yml"] = "YAML Document", ["ttf"] = "TrueType Font File", ["otf"] = "OpenType Font File",
        ["lnk"] = "Shortcut", ["url"] = "Internet Shortcut",
        ["gdoc"] = "Google Docs Document", ["gsheet"] = "Google Sheets Spreadsheet",
        ["gslides"] = "Google Slides Presentation", ["gdraw"] = "Google Drawing",
        ["gform"] = "Google Form", ["gsite"] = "Google Site", ["gjam"] = "Google Jamboard",
        ["protondoc"] = "Proton Docs Document", ["protonsheet"] = "Proton Sheets Spreadsheet",
        ["protonslides"] = "Proton Slides Presentation",
        ["rs"] = "Rust Source File", ["c"] = "C Source File", ["h"] = "C Header File",
        ["cpp"] = "C++ Source File", ["cs"] = "C# Source File",
    };

    public static string Kind(Entry e)
    {
        if (e.IsDir) return e.IsLink ? "Folder Shortcut" : "File folder";
        if (e.IsLink) return "Shortcut";
        if (KindNames.TryGetValue(e.Ext, out var known)) return known;
        return e.Ext.Length == 0 ? "File" : $"{e.Ext.ToUpperInvariant()} File";
    }

    [GeneratedRegex("^(png|jpe?g|gif|bmp|webp|avif|svg|ico|tiff?|heic|heif)$")] private static partial Regex ImageExt();
    [GeneratedRegex("^(mp3|wav|flac|aac|m4a|ogg|oga|opus|wma|aiff?)$")] private static partial Regex AudioExt();
    [GeneratedRegex("^(mp4|m4v|mov|avi|mkv|webm|wmv|flv|mpe?g|3gp|ogv)$")] private static partial Regex VideoExt();
    [GeneratedRegex("^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|cab|iso|dmg)$")] private static partial Regex ArchiveExt();
    [GeneratedRegex("^(docx?|xlsx?|pptx?|pdf|odt|ods|odp|pages|numbers|key|rtf|txt|md|log|csv)$")] private static partial Regex DocumentExt();
    [GeneratedRegex("^(js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|h|cpp|hpp|cs|swift|kt|php|sh|css|scss|html?|json|ya?ml|xml|toml|ini|cfg|conf|sql|lua)$")] private static partial Regex CodeExt();

    /// <summary>Coarse family, used to pick an icon.</summary>
    public static string Family(Entry e)
    {
        if (e.IsDir) return e.Ext == "app" || e.Name.EndsWith(".app", StringComparison.OrdinalIgnoreCase) ? "program" : "folder";
        var x = e.Ext;
        if (ImageExt().IsMatch(x)) return "image";
        if (AudioExt().IsMatch(x)) return "audio";
        if (VideoExt().IsMatch(x)) return "video";
        if (ArchiveExt().IsMatch(x)) return "archive";
        if (DocumentExt().IsMatch(x)) return "document";
        if (CodeExt().IsMatch(x)) return "code";
        return "file";
    }
}

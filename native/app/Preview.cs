using System.Text;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>
/// Explorer's preview pane: what the selection looks like, then its details.
/// Images are decoded here; text files show their opening lines; anything else
/// asks Quick Look (the C/C++ platform layer) for a thumbnail, and falls back
/// to the large icon. All reading happens off the UI thread, and a newer
/// selection always wins over a slower, older one.
/// </summary>
public sealed class PreviewPane : Border
{
    private const int PixelSize = 640;          // decode width: sharp on Retina at the pane's width
    private const int TextBytes = 48 * 1024;    // how much of a text file to read
    private const int TextLines = 400;

    private static readonly HashSet<string> Decodable = ["png", "jpg", "jpeg", "gif", "bmp", "webp", "ico"];
    private static readonly HashSet<string> TextExt =
    [
        "txt", "md", "markdown", "log", "csv", "tsv", "json", "jsonc", "xml", "yaml", "yml", "toml", "ini", "cfg", "conf",
        "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "c", "h", "cpp", "hpp", "cc", "m", "mm",
        "cs", "csproj", "sln", "swift", "kt", "php", "sh", "zsh", "bash", "fish", "css", "scss", "less", "html", "htm",
        "sql", "lua", "pl", "r", "gradle", "cmake", "mel", "gitignore", "editorconfig", "env", "plist", "strings", "svg",
    ];

    private readonly Image _image = new() { Stretch = Stretch.Uniform, MaxHeight = 300, HorizontalAlignment = HorizontalAlignment.Center };
    private readonly TextBlock _text = new()
    {
        FontFamily = new FontFamily("Menlo, Consolas, monospace"),
        FontSize = 11,
        TextWrapping = TextWrapping.NoWrap,
    };
    private readonly Border _textBox;
    private readonly TextBlock _name = new() { FontSize = 16, FontWeight = FontWeight.SemiBold, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 14, 0, 2) };
    private readonly TextBlock _kind = new() { Opacity = 0.7, TextWrapping = TextWrapping.Wrap };
    private readonly Grid _details = new() { ColumnDefinitions = new ColumnDefinitions("Auto,*"), Margin = new Thickness(0, 14, 0, 0) };
    private readonly TextBlock _hint = new() { Opacity = 0.6, TextWrapping = TextWrapping.Wrap, HorizontalAlignment = HorizontalAlignment.Center, TextAlignment = TextAlignment.Center, Margin = new Thickness(0, 40, 0, 0) };
    private int _generation;

    public PreviewPane()
    {
        _textBox = new Border
        {
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(10, 8),
            MaxHeight = 320,
            ClipToBounds = true,
            Child = _text,
        };
        _textBox.Bind(BackgroundProperty, _textBox.GetResourceObservable("SystemControlBackgroundChromeMediumLowBrush"));

        Padding = new Thickness(16, 16, 16, 12);
        Child = new ScrollViewer
        {
            HorizontalScrollBarVisibility = Avalonia.Controls.Primitives.ScrollBarVisibility.Disabled,
            Content = new StackPanel { Children = { _hint, _image, _textBox, _name, _kind, _details } },
        };
        Clear("Select a file to preview.");
    }

    /// <summary>Show <paramref name="items"/> (the selection) in <paramref name="folder"/>.</summary>
    public async void Show(IReadOnlyList<Entry> items, Entry? folder, bool showHidden)
    {
        var gen = ++_generation;
        if (items.Count == 0)
        {
            if (folder is null) { Clear("Select a file to preview."); return; }
            items = [folder];
        }
        if (items.Count > 1)
        {
            var files = items.Where(e => !e.IsDir).ToList();
            ulong bytes = (ulong)files.Sum(f => (decimal)f.Size);
            Set(Icons.Large("files/generic"), null, $"{items.Count} items selected",
                $"{files.Count} files, {items.Count - files.Count} folders",
                files.Count > 0 ? [("Size", $"{Formatting.Size(bytes)}")] : []);
            return;
        }

        var e = items[0];
        var rows = new List<(string, string)>();
        if (!e.IsDir) rows.Add(("Size", $"{Formatting.Size(e.Size)}  ({Formatting.Bytes(e.Size)})"));
        rows.Add(("Date modified", Formatting.Date(e.Mtime)));
        if (e.Birthtime > 0) rows.Add(("Date created", Formatting.Date(e.Birthtime)));
        rows.Add(("Location", Path.GetDirectoryName(e.Path) ?? "/"));

        // Show the details at once with the plain icon; the picture follows.
        Set(Icons.LargeFor(e), null, e.Name, Formatting.Kind(e), rows);

        var (picture, text, extra) = await Task.Run(() => Render(e, showHidden));
        if (gen != _generation) return;    // the selection moved on while we read
        if (extra is not null) rows.Insert(e.IsDir ? 0 : 1, extra.Value);
        Set(picture ?? Icons.LargeFor(e), text, e.Name, Formatting.Kind(e), rows, isThumbnail: picture is not null);
    }

    /// <summary>Off the UI thread: the picture or text for one item, plus one extra detail row.</summary>
    private static (Bitmap? Picture, string? Text, (string, string)? Extra) Render(Entry e, bool showHidden)
    {
        try
        {
            if (e.IsDir && Formatting.Family(e) == "folder")
            {
                var listing = Core.ListDir(e.Path, showHidden);
                return (null, null, listing.Ok ? ("Contains", Formatting.Items(listing.Entries.Count)) : null);
            }
            if (e.Broken) return (null, null, null);

            if (Decodable.Contains(e.Ext) && e.Size < 200 * 1024 * 1024)
            {
                using var stream = File.OpenRead(e.Path);
                var bitmap = Bitmap.DecodeToWidth(stream, PixelSize, BitmapInterpolationMode.HighQuality);
                return (bitmap, null, null);
            }
            if (LooksLikeText(e)) return (null, ReadText(e.Path), null);

            // PDFs, videos, Office files, fonts, 3D files…: whatever Quick Look can draw.
            var png = Platform.Thumbnail(e.Path, PixelSize);
            if (png is not null) return (new Bitmap(new MemoryStream(png)), null, null);
        }
        catch
        {
            // Unreadable or undecodable: the large icon stands in.
        }
        return (null, null, null);
    }

    private static bool LooksLikeText(Entry e)
    {
        if (e.IsDir || e.Size == 0) return false;
        if (TextExt.Contains(e.Ext)) return true;
        if (e.Ext.Length > 0 && e.Size > 1024 * 1024) return false;
        // No extension (README, Makefile, dotfiles) or an unknown one: sniff for NUL bytes.
        Span<byte> head = stackalloc byte[4096];
        using var f = File.OpenRead(e.Path);
        int n = f.Read(head);
        return n > 0 && head[..n].IndexOf((byte)0) < 0;
    }

    private static string ReadText(string path)
    {
        var buffer = new byte[TextBytes];
        int n;
        using (var f = File.OpenRead(path)) n = f.ReadAtLeast(buffer, buffer.Length, throwOnEndOfStream: false);
        var text = Encoding.UTF8.GetString(buffer, 0, n).Replace("\r\n", "\n").Replace('\t', ' ');
        var lines = text.Split('\n');
        if (lines.Length > TextLines) text = string.Join('\n', lines.Take(TextLines));
        return text.TrimEnd('�');   // a multi-byte character cut by the read limit
    }

    private void Clear(string hint)
    {
        _hint.Text = hint;
        _hint.IsVisible = true;
        _image.IsVisible = _textBox.IsVisible = _name.IsVisible = _kind.IsVisible = _details.IsVisible = false;
    }

    private void Set(Bitmap? picture, string? text, string name, string kind, IList<(string Label, string Value)> rows, bool isThumbnail = false)
    {
        _hint.IsVisible = false;
        _image.Source = picture;
        _image.IsVisible = text is null && picture is not null;
        // Icons are drawn at a modest size; real thumbnails get the full width.
        _image.MaxHeight = isThumbnail ? 300 : 128;
        _image.Margin = new Thickness(0, isThumbnail ? 0 : 24, 0, isThumbnail ? 0 : 8);
        _text.Text = text ?? "";
        _textBox.IsVisible = text is not null;
        _name.Text = name;
        _kind.Text = kind;
        _name.IsVisible = _kind.IsVisible = _details.IsVisible = true;

        _details.Children.Clear();
        _details.RowDefinitions.Clear();
        for (int i = 0; i < rows.Count; i++)
        {
            _details.RowDefinitions.Add(new RowDefinition(GridLength.Auto));
            var label = new TextBlock { Text = rows[i].Label, Opacity = 0.65, FontSize = 12, Margin = new Thickness(0, 3, 12, 3) };
            var value = new TextBlock { Text = rows[i].Value, FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 3) };
            Grid.SetRow(label, i);
            Grid.SetRow(value, i);
            Grid.SetColumn(value, 1);
            _details.Children.Add(label);
            _details.Children.Add(value);
        }
    }
}

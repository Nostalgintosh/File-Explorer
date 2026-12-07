using Avalonia;
using Avalonia.Collections;
using Avalonia.Controls;
using Avalonia.Controls.Documents;
using Avalonia.Controls.Shapes;
using Avalonia.Layout;
using Avalonia.Media;

namespace FileExplorer;

internal sealed record GlyphPart(string Data, bool Fill, double[]? Dash);
internal sealed record GlyphDef(double Stroke, GlyphPart[] Parts);

/// <summary>
/// The Electron build's UI glyphs (src/renderer/js/glyphs.js): Segoe Fluent-style
/// line icons on a 16×16 grid, drawn as paths in the text colour of whatever
/// holds them, so they follow light/dark, hover and disabled states.
/// The path data lives in Generated/Glyphs.g.cs.
/// </summary>
internal static partial class Glyphs
{
    private static readonly Dictionary<string, Geometry> Parsed = new();

    public static bool Has(string name) => Defs.ContainsKey(name);

    /// <summary>Parse every glyph; returns the failures. FE_CHECK_GLYPHS=1 runs it at startup.</summary>
    public static List<string> CheckAll()
    {
        var failures = new List<string>();
        foreach (var (name, def) in Defs)
        {
            for (int i = 0; i < def.Parts.Length; i++)
            {
                try { StreamGeometry.Parse(def.Parts[i].Data); }
                catch (Exception ex) { failures.Add($"{name}#{i}: {ex.Message}"); }
            }
        }
        return failures;
    }

    /// <summary>A <paramref name="size"/>-pixel glyph, or an empty box for an unknown name.</summary>
    public static Control Icon(string name, double size = 16)
    {
        var canvas = new Canvas { Width = 16, Height = 16 };
        if (Defs.TryGetValue(name, out var def))
        {
            for (int i = 0; i < def.Parts.Length; i++)
            {
                var part = def.Parts[i];
                var path = new Avalonia.Controls.Shapes.Path { Data = Geometry(name, i, part.Data) };
                var colour = path.GetObservable(TextElement.ForegroundProperty);
                if (part.Fill)
                {
                    path.Bind(Shape.FillProperty, colour);
                }
                else
                {
                    path.Bind(Shape.StrokeProperty, colour);
                    path.StrokeThickness = def.Stroke;
                    path.StrokeLineCap = PenLineCap.Round;
                    path.StrokeJoin = PenLineJoin.Round;
                    if (part.Dash is { } dash) path.StrokeDashArray = new AvaloniaList<double>(dash.Select(d => d / def.Stroke));
                }
                canvas.Children.Add(path);
            }
        }
        return new Viewbox
        {
            Width = size,
            Height = size,
            Stretch = Stretch.Uniform,
            VerticalAlignment = VerticalAlignment.Center,
            Child = canvas,
        };
    }

    /// <summary>A glyph beside a label, as Explorer's command bar shows them.</summary>
    public static Control Labelled(string glyph, string text, double spacing = 8) => new StackPanel
    {
        Orientation = Orientation.Horizontal,
        Spacing = spacing,
        Children =
        {
            Icon(glyph),
            new TextBlock { Text = text, VerticalAlignment = VerticalAlignment.Center },
        },
    };

    private static Geometry Geometry(string name, int index, string data)
    {
        var key = $"{name}#{index}";
        lock (Parsed)
        {
            if (!Parsed.TryGetValue(key, out var geometry))
            {
                try
                {
                    geometry = StreamGeometry.Parse(data);
                }
                catch (Exception ex)
                {
                    // A bad glyph draws nothing rather than taking a menu down with it.
                    Console.Error.WriteLine($"glyph {key}: {ex.Message}");
                    geometry = new StreamGeometry();
                }
                Parsed[key] = geometry;
            }
            return geometry;
        }
    }
}

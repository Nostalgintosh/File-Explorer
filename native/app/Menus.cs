using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Controls.Shapes;
using Avalonia.Interactivity;
using Avalonia.Layout;
using Avalonia.LogicalTree;
using Avalonia.Media;
using Avalonia.VisualTree;

namespace FileExplorer;

/// <summary>How a menu row shows its state: a check mark, a radio dot, or nothing.</summary>
public enum Check { None, On, Radio }

/// <summary>One entry of a menu, in the declarative shape of src/renderer/js/menudefs.js.</summary>
public abstract record Spec;

public sealed record Cmd(string Label, string? Glyph = null, Action? Action = null, string? Accel = null,
    bool Enabled = true, Check Check = Check.None, bool Danger = false, IReadOnlyList<Spec?>? Items = null) : Spec;

public sealed record Sep : Spec;

/// <summary>The cut / copy / paste / rename / share / delete strip at the top of a file's menu.</summary>
public sealed record IconBar(IReadOnlyList<Cmd> Buttons) : Spec;

/// <summary>
/// Builds Windows 11 context menus (menus.css): a 16px check column when any row
/// has state, a 16px icon column, the label, dimmed accelerator text on the
/// right, and a chevron for submenus. Null entries are skipped, so a spec can
/// use <c>condition ? new Cmd(…) : null</c> the way menudefs.js uses <c>&amp;&amp;</c>.
/// </summary>
public static class Menus
{
    public static ContextMenu Build(IEnumerable<Spec?> specs)
    {
        var menu = new ContextMenu();
        Fill(menu.Items, specs.ToList());
        return menu;
    }

    /// <summary>Open <paramref name="specs"/> under a command-bar button.</summary>
    public static void OpenBelow(Control anchor, IEnumerable<Spec?> specs)
    {
        var menu = Build(specs);
        menu.Placement = PlacementMode.BottomEdgeAlignedLeft;
        menu.PlacementTarget = anchor;
        menu.Open(anchor);
    }

    private static void Fill(ItemCollection target, List<Spec?> specs)
    {
        var rows = Tidy(specs);
        bool checks = rows.OfType<Cmd>().Any(c => c.Check != Check.None);
        bool icons = rows.OfType<Cmd>().Any(c => c.Glyph is not null);
        foreach (var spec in rows)
        {
            switch (spec)
            {
                case Sep:
                    target.Add(new Separator { Classes = { "menu" } });
                    break;
                case IconBar bar:
                    target.Add(Strip(bar));
                    break;
                case Cmd cmd:
                    target.Add(Item(cmd, checks, icons));
                    break;
            }
        }
    }

    /// <summary>Drop nulls, and separators that would lead, trail or double up.</summary>
    private static List<Spec> Tidy(List<Spec?> specs)
    {
        var rows = new List<Spec>();
        foreach (var s in specs)
        {
            if (s is null) continue;
            if (s is Sep && (rows.Count == 0 || rows[^1] is Sep or IconBar)) continue;
            rows.Add(s);
        }
        while (rows.Count > 0 && rows[^1] is Sep) rows.RemoveAt(rows.Count - 1);
        return rows;
    }

    private static MenuItem Item(Cmd cmd, bool checkColumn, bool iconColumn)
    {
        var row = new Grid
        {
            ColumnDefinitions = new ColumnDefinitions($"{(checkColumn ? "16,10" : "0,0")},{(iconColumn ? "16,12" : "0,0")},*,Auto"),
            VerticalAlignment = VerticalAlignment.Center,
        };
        if (checkColumn && cmd.Check != Check.None)
        {
            var mark = cmd.Check == Check.Radio
                ? (Control)new Ellipse { Width = 6, Height = 6, [!Shape.FillProperty] = new Avalonia.Data.Binding("Foreground") { RelativeSource = new Avalonia.Data.RelativeSource { AncestorType = typeof(MenuItem) } } }
                : Glyphs.Icon("check", 13);
            mark.HorizontalAlignment = HorizontalAlignment.Center;
            mark.VerticalAlignment = VerticalAlignment.Center;
            row.Children.Add(mark);
        }
        if (cmd.Glyph is { } glyph)
        {
            var icon = Glyphs.Icon(glyph);
            Grid.SetColumn(icon, 2);
            row.Children.Add(icon);
        }
        var label = new TextBlock { Text = cmd.Label, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
        Grid.SetColumn(label, 4);
        row.Children.Add(label);
        if (cmd.Accel is { } accel)
        {
            var text = new TextBlock
            {
                Text = accel,
                FontSize = Fonts.Caption,
                Margin = new Thickness(24, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center,
            };
            text.Bind(TextBlock.ForegroundProperty, text.GetResourceObservable("FeTextSecondary"));
            Grid.SetColumn(text, 5);
            row.Children.Add(text);
        }

        var item = new MenuItem { Header = row, IsEnabled = cmd.Enabled };
        AutomationProperties.SetName(item, cmd.Label);
        if (cmd.Danger) item.Classes.Add("danger");
        if (cmd.Items is { } children)
        {
            Fill(item.Items, children.ToList());
        }
        else if (cmd.Action is { } action)
        {
            item.Click += (_, e) => { e.Handled = true; action(); };
        }
        return item;
    }

    private static MenuItem Strip(IconBar bar)
    {
        var grid = new UniformGrid { Rows = 1, Columns = bar.Buttons.Count, Margin = new Thickness(2, 2, 2, 2) };
        foreach (var cmd in bar.Buttons)
        {
            var b = new Button { Content = Glyphs.Icon(cmd.Glyph ?? "ellipsis"), IsEnabled = cmd.Enabled, Classes = { "strip" } };
            if (cmd.Danger) b.Classes.Add("danger");
            ToolTip.SetTip(b, cmd.Label);
            AutomationProperties.SetName(b, cmd.Label);
            b.Click += (_, e) =>
            {
                e.Handled = true;
                b.FindLogicalAncestorOfType<ContextMenu>()?.Close();
                cmd.Action?.Invoke();
            };
            grid.Children.Add(b);
        }
        // A row of buttons that lives in the menu; the row itself does nothing.
        return new MenuItem { Header = grid, Classes = { "iconbar" }, StaysOpenOnClick = true };
    }
}

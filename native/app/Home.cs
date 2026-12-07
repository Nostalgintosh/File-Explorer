using System.Collections.ObjectModel;
using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Controls.Templates;
using Avalonia.Data;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Markup.Xaml.MarkupExtensions;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Styling;
using Avalonia.VisualTree;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>One row of Home's details list.</summary>
public sealed class HomeRow(HomeEntry item)
{
    private static readonly string UserHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

    public HomeEntry Item { get; } = item;
    public Entry Entry { get; } = item.Entry;
    public string Name => Item.Name;
    public Bitmap? Icon { get; } = Icons.For(item.Entry);
    public string Location { get; } = FriendlyLocation(item.Path);
    public string Accessed { get; } = Formatting.Date(item.Accessed > 0 ? item.Accessed : item.Mtime);
    public string Kind { get; } = Formatting.Kind(item.Entry);
    public string Activity => Item.Activity;

    /// <summary>"Documents" or "Projects/app" rather than a full path, as Explorer shows it.</summary>
    public static string FriendlyLocation(string path)
    {
        var dir = System.IO.Path.GetDirectoryName(path) ?? "/";
        if (dir == UserHome) return System.IO.Path.GetFileName(UserHome);
        if (dir.StartsWith(UserHome + "/")) return dir[(UserHome.Length + 1)..];
        return dir;
    }
}

/// <summary>
/// The Home page, Explorer's landing view (src/renderer/js/home.js): a Recent
/// carousel of preview cards over a Recent / Favorites / Shared details list.
/// The lists come from the Rust core (store.rs); card thumbnails come from
/// Quick Look through the platform layer, off the UI thread.
/// </summary>
public sealed class HomeView : Border
{
    public const string Path = "explorer://home";
    private const string ColumnWidths = "*,170,190,160";
    private const int CardThumb = 360;

    /// <summary>Open an item (double-click, Enter).</summary>
    public Action<Entry>? Activate;
    /// <summary>The window's item menu for the selection.</summary>
    public Func<ContextMenu>? ItemMenu;
    /// <summary>The window's menu for empty space.</summary>
    public Func<ContextMenu>? BackgroundMenu;
    public event Action? SelectionChanged;

    private readonly StackPanel _page = new() { Margin = new Thickness(20, 14, 20, 20) };
    private readonly StackPanel _recentHeader;
    private readonly StackPanel _rail = new() { Orientation = Orientation.Horizontal, Spacing = 12 };
    private readonly ScrollViewer _railScroll;
    private readonly ContentControl _chevron = new() { Content = Glyphs.Icon("chevronDown", 12), VerticalAlignment = VerticalAlignment.Center };
    private readonly StackPanel _pills = new() { Orientation = Orientation.Horizontal, Spacing = 6, Margin = new Thickness(0, 18, 0, 10) };
    private readonly ListBox _list = new() { SelectionMode = SelectionMode.Multiple, Background = Brushes.Transparent };
    private readonly ObservableCollection<HomeRow> _rows = [];
    private readonly StackPanel _empty = new() { HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 48), Spacing = 6, IsVisible = false };
    private readonly Image _emptyIcon = new() { Width = 96, Height = 96, HorizontalAlignment = HorizontalAlignment.Center };
    private readonly TextBlock _emptyTitle = new() { FontFamily = Fonts.Display, FontSize = 16, FontWeight = FontWeight.SemiBold, HorizontalAlignment = HorizontalAlignment.Center };
    private readonly TextBlock _emptyDetail = new() { Opacity = 0.7, HorizontalAlignment = HorizontalAlignment.Center };

    private List<HomeEntry> _items = [];
    private string _which = "recent";
    private string _query = "";
    private bool _collapsed;
    private int _generation;
    private bool _syncing;
    private static readonly Dictionary<string, Bitmap?> Thumbs = new();

    public HomeView()
    {
        // Selected cards share the list's accent so the two read as one selection.
        Styles.Add(new Style(x => x.OfType<Border>().Class("card"))
        {
            Setters = { new Setter(BackgroundProperty, new DynamicResourceExtension("SystemControlBackgroundChromeMediumLowBrush")) },
        });
        Styles.Add(new Style(x => x.OfType<Border>().Class("card").Class(":pointerover"))
        {
            Setters = { new Setter(BackgroundProperty, new DynamicResourceExtension("SystemControlBackgroundListLowBrush")) },
        });
        Styles.Add(new Style(x => x.OfType<Border>().Class("card").Class("selected"))
        {
            Setters = { new Setter(BackgroundProperty, new DynamicResourceExtension("SystemControlHighlightListAccentLowBrush")) },
        });
        Styles.Add(new Style(x => x.OfType<Button>().Class("pill"))
        {
            Setters =
            {
                new Setter(Button.BackgroundProperty, Brushes.Transparent),
                new Setter(Button.CornerRadiusProperty, new CornerRadius(14)),
                new Setter(Button.PaddingProperty, new Thickness(14, 5)),
            },
        });
        Styles.Add(new Style(x => x.OfType<Button>().Class("pill").Class("active"))
        {
            Setters = { new Setter(Button.BackgroundProperty, new DynamicResourceExtension("SystemControlHighlightListAccentLowBrush")) },
        });

        // Recent ⌄                                              ‹  ›
        var collapse = new Button
        {
            Content = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                Spacing = 8,
                Children = { _chevron, new TextBlock { Text = "Recent", FontFamily = Fonts.Display, FontSize = 15, FontWeight = FontWeight.SemiBold } },
            },
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
            Padding = new Thickness(4, 2),
        };
        ToolTip.SetTip(collapse, "Collapse");
        AutomationProperties.SetName(collapse, "Recent");
        collapse.Click += (_, _) => { _collapsed = !_collapsed; Render(); };
        _railScroll = new ScrollViewer
        {
            Content = _rail,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden,
            VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Margin = new Thickness(0, 10, 0, 0),
        };
        var left = RailButton("chevronLeft", "Scroll left", -1);
        var right = RailButton("chevronRight", "Scroll right", 1);
        var header = new DockPanel { LastChildFill = true };
        var nav = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Children = { left, right } };
        DockPanel.SetDock(nav, Dock.Right);
        header.Children.Add(nav);
        header.Children.Add(collapse);
        _recentHeader = new StackPanel { Children = { header, _railScroll } };

        foreach (var (key, label, icon) in new[] { ("recent", "Recent", "clock"), ("favorites", "Favorites", "star"), ("shared", "Shared", "people") })
        {
            var pill = new Button
            {
                Tag = key,
                Classes = { "pill" },
                [AutomationProperties.NameProperty] = label,
                Content = new StackPanel
                {
                    Orientation = Orientation.Horizontal,
                    Spacing = 6,
                    Children = { Glyphs.Icon(icon), new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center } },
                },
            };
            pill.Click += (_, _) => Show(key);
            _pills.Children.Add(pill);
        }

        var columns = new Grid { ColumnDefinitions = new ColumnDefinitions(ColumnWidths), Margin = new Thickness(12, 0, 12, 4), Opacity = 0.75 };
        string[] titles = ["Name", "Date accessed", "Type", "Activity"];
        for (int i = 0; i < titles.Length; i++)
        {
            var t = new TextBlock { Text = titles[i], FontSize = 12 };
            Grid.SetColumn(t, i);
            columns.Children.Add(t);
        }

        _list.ItemsSource = _rows;
        _list.ItemTemplate = new FuncDataTemplate<HomeRow>((_, _) =>
        {
            var name = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                Spacing = 10,
                Children =
                {
                    new Image { Width = 20, Height = 20, VerticalAlignment = VerticalAlignment.Center, [!Image.SourceProperty] = new Binding(nameof(HomeRow.Icon)) },
                    new StackPanel
                    {
                        VerticalAlignment = VerticalAlignment.Center,
                        Children =
                        {
                            new TextBlock { TextTrimming = TextTrimming.CharacterEllipsis, [!TextBlock.TextProperty] = new Binding(nameof(HomeRow.Name)) },
                            new TextBlock { FontSize = 11, Opacity = 0.65, TextTrimming = TextTrimming.CharacterEllipsis, [!TextBlock.TextProperty] = new Binding(nameof(HomeRow.Location)) },
                        },
                    },
                },
            };
            var row = new Grid { ColumnDefinitions = new ColumnDefinitions(ColumnWidths), Height = 40 };
            row.Children.Add(name);
            Control[] cells =
            [
                Cell(nameof(HomeRow.Accessed)),
                Cell(nameof(HomeRow.Kind)),
                Cell(nameof(HomeRow.Activity)),
            ];
            for (int i = 0; i < cells.Length; i++)
            {
                Grid.SetColumn(cells[i], i + 1);
                row.Children.Add(cells[i]);
            }
            return row;
        });
        // Home's page scrolls as a whole; the list just grows.
        ScrollViewer.SetVerticalScrollBarVisibility(_list, ScrollBarVisibility.Disabled);
        _list.SelectionChanged += (_, _) =>
        {
            if (_syncing) return;
            SyncCards();
            SelectionChanged?.Invoke();
        };
        _list.DoubleTapped += (_, e) =>
        {
            if (e.Source is Visual v && v.FindAncestorOfType<ListBoxItem>()?.DataContext is HomeRow row) Activate?.Invoke(row.Entry);
        };
        _list.ContextRequested += (_, _) => _list.ContextMenu = _list.SelectedItems?.Count > 0 ? ItemMenu?.Invoke() : BackgroundMenu?.Invoke();

        _empty.Children.Add(_emptyIcon);
        _empty.Children.Add(_emptyTitle);
        _empty.Children.Add(_emptyDetail);

        _page.Children.Add(_recentHeader);
        _page.Children.Add(_pills);
        _page.Children.Add(columns);
        _page.Children.Add(_list);
        _page.Children.Add(_empty);
        var scroll = new ScrollViewer { Content = _page, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
        // Right-clicking Home's empty space offers the same menu the file list does.
        scroll.ContextRequested += (_, e) =>
        {
            if (e.Source is Visual v && (v.FindAncestorOfType<ListBoxItem>() is not null || v.FindAncestorOfType<Border>(includeSelf: true) is { } b && b.Classes.Contains("card"))) return;
            scroll.ContextMenu = BackgroundMenu?.Invoke();
        };
        Child = scroll;
    }

    private static TextBlock Cell(string property) => new()
    {
        VerticalAlignment = VerticalAlignment.Center,
        TextTrimming = TextTrimming.CharacterEllipsis,
        Opacity = 0.85,
        [!TextBlock.TextProperty] = new Binding(property),
    };

    private Button RailButton(string glyph, string tip, int direction)
    {
        var b = new Button
        {
            Content = Glyphs.Icon(glyph),
            Width = 30,
            Height = 28,
            Padding = new Thickness(0),
            HorizontalContentAlignment = HorizontalAlignment.Center,
            VerticalContentAlignment = VerticalAlignment.Center,
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
        };
        ToolTip.SetTip(b, tip);
        AutomationProperties.SetName(b, tip);
        b.Click += (_, _) =>
        {
            var x = Math.Clamp(_railScroll.Offset.X + direction * 440, 0, Math.Max(0, _rail.Bounds.Width - _railScroll.Viewport.Width));
            _railScroll.Offset = new Vector(x, 0);
        };
        return b;
    }

    /// <summary>Which list is showing: "recent", "favorites" or "shared".</summary>
    public string Which => _which;

    public int Count => _rows.Count;

    public void SelectAll() => _list.SelectAll();
    public void SelectNone() => _list.UnselectAll();
    public void InvertSelection()
    {
        var selected = _list.SelectedItems?.OfType<HomeRow>().ToHashSet() ?? [];
        _list.UnselectAll();
        foreach (var row in _rows.Where(r => !selected.Contains(r))) _list.SelectedItems?.Add(row);
    }

    public List<Entry> Selected() => _list.SelectedItems?.OfType<HomeRow>().Select(r => r.Entry).ToList() ?? [];

    /// <summary>Switch the pill and reload.</summary>
    public void Show(string which, IReadOnlySet<string>? select = null)
    {
        _which = which;
        Refresh(select);
    }

    /// <summary>Show <paramref name="which"/> filtered by <paramref name="query"/>, reading it afresh.</summary>
    public void Show(string which, string query, IReadOnlySet<string>? select)
    {
        _query = query.Trim();
        Show(which, select);
    }

    /// <summary>Filter by the window's search box.</summary>
    public void Filter(string query)
    {
        _query = query.Trim();
        Render(Selected().Select(e => e.Path).ToHashSet());
    }

    /// <summary>Re-read the current list off the UI thread, keeping the selection.</summary>
    public async void Refresh(IReadOnlySet<string>? select = null)
    {
        var keep = select ?? Selected().Select(e => e.Path).ToHashSet();
        var gen = ++_generation;
        var which = _which;
        var items = which switch
        {
            "favorites" => await Task.Run(() => Core.Home.Favorites()),
            "shared" => [],
            _ => await Task.Run(() => Core.Home.Recents(40)),
        };
        if (gen != _generation) return;
        _items = items;
        Render(keep);
    }

    private void Render(IReadOnlySet<string>? keep = null)
    {
        keep ??= Selected().Select(e => e.Path).ToHashSet();
        var visible = _query.Length == 0 ? _items : _items.Where(i => i.Name.Contains(_query, StringComparison.CurrentCultureIgnoreCase)).ToList();

        foreach (var pill in _pills.Children.OfType<Button>()) pill.Classes.Set("active", (string?)pill.Tag == _which);

        // The carousel belongs to Recent only, as in Explorer.
        _recentHeader.IsVisible = _which == "recent" && visible.Count > 0;
        _chevron.Content = Glyphs.Icon(_collapsed ? "chevronRight" : "chevronDown", 12);
        _railScroll.IsVisible = !_collapsed;
        _rail.Children.Clear();
        if (_which == "recent" && !_collapsed)
        {
            var cards = visible.Take(12).ToList();
            foreach (var item in cards) _rail.Children.Add(Card(item));
            LoadThumbs(cards, _generation);
        }

        _syncing = true;
        _rows.Clear();
        foreach (var item in visible) _rows.Add(new HomeRow(item));
        foreach (var row in _rows.Where(r => keep.Contains(r.Item.Path))) _list.SelectedItems?.Add(row);
        _syncing = false;
        SyncCards();

        _empty.IsVisible = _rows.Count == 0;
        if (_rows.Count == 0)
        {
            var searching = _query.Length > 0;
            _emptyIcon.Source = Icons.Large(_which == "favorites" ? "emblems/star" : "objects/recent");
            (_emptyTitle.Text, _emptyDetail.Text) = searching
                ? ($"No items match “{_query}”.", "Try a different search term.")
                : _which switch
                {
                    "favorites" => ("No favorites yet.", "Right-click a file and choose “Add to Favorites” to pin it here."),
                    "shared" => ("Shared items aren’t available here.", "Open your cloud provider to manage files shared with you."),
                    _ => ("No recent files.", "Files you open in File Explorer will show up here."),
                };
        }
        SelectionChanged?.Invoke();
    }

    /* ============================================================= cards */

    private Border Card(HomeEntry item)
    {
        var picture = new Image
        {
            Source = Icons.LargeFor(item.Entry),
            Width = 72,
            Height = 72,
            Stretch = Stretch.Uniform,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
        };
        var preview = new Border
        {
            Height = 112,
            CornerRadius = new CornerRadius(6),
            ClipToBounds = true,
            Margin = new Thickness(0, 8),
            Child = picture,
        };
        preview.Bind(BackgroundProperty, preview.GetResourceObservable("SystemRegionBrush"));

        var card = new Border
        {
            Width = 212,
            Padding = new Thickness(12, 10),
            CornerRadius = new CornerRadius(8),
            Classes = { "card" },
            Tag = item,
            Child = new StackPanel
            {
                Children =
                {
                    new StackPanel
                    {
                        Children =
                        {
                            new TextBlock { Text = item.Activity, FontSize = 12, FontWeight = FontWeight.SemiBold },
                            new TextBlock { Text = Formatting.Date(item.Mtime), FontSize = 11, Opacity = 0.65 },
                        },
                    },
                    preview,
                    new StackPanel
                    {
                        Orientation = Orientation.Horizontal,
                        Spacing = 8,
                        Children =
                        {
                            new Image { Source = Icons.For(item.Entry), Width = 16, Height = 16, VerticalAlignment = VerticalAlignment.Center },
                            new StackPanel
                            {
                                Width = 160,
                                Children =
                                {
                                    new TextBlock { Text = item.Name, TextTrimming = TextTrimming.CharacterEllipsis },
                                    new TextBlock { Text = HomeRow.FriendlyLocation(item.Path), FontSize = 11, Opacity = 0.65, TextTrimming = TextTrimming.CharacterEllipsis },
                                },
                            },
                        },
                    },
                },
            },
        };
        ToolTip.SetTip(card, item.Path);
        card.PointerPressed += (_, e) =>
        {
            var point = e.GetCurrentPoint(card).Properties;
            if (point.IsLeftButtonPressed && e.ClickCount == 2) { Activate?.Invoke(item.Entry); return; }
            if (point.IsLeftButtonPressed || point.IsRightButtonPressed && !IsSelected(item)) SelectOnly(item);
        };
        card.ContextRequested += (_, _) => card.ContextMenu = ItemMenu?.Invoke();
        return card;
    }

    private bool IsSelected(HomeEntry item) => Selected().Any(e => e.Path == item.Path);

    private void SelectOnly(HomeEntry item)
    {
        var row = _rows.FirstOrDefault(r => r.Item.Path == item.Path);
        if (row is null) return;
        _list.SelectedItems?.Clear();
        _list.SelectedItems?.Add(row);
        _list.ScrollIntoView(row);
    }

    private void SyncCards()
    {
        var selected = Selected().Select(e => e.Path).ToHashSet();
        foreach (var card in _rail.Children.OfType<Border>())
            card.Classes.Set("selected", card.Tag is HomeEntry item && selected.Contains(item.Path));
    }

    /// <summary>Swap Quick Look thumbnails in for the icons, one at a time, off the UI thread.</summary>
    private async void LoadThumbs(List<HomeEntry> items, int gen)
    {
        foreach (var item in items)
        {
            if (Formatting.Family(item.Entry) is not ("image" or "video" or "document")) continue;
            var key = $"{item.Path}|{item.Mtime}";
            Bitmap? bitmap;
            bool known;
            lock (Thumbs) known = Thumbs.TryGetValue(key, out bitmap);
            if (!known)
            {
                bitmap = await Task.Run(() =>
                {
                    try
                    {
                        var png = Platform.Thumbnail(item.Path, CardThumb);
                        return png is null ? null : new Bitmap(new MemoryStream(png));
                    }
                    catch
                    {
                        return null;
                    }
                });
                lock (Thumbs) Thumbs[key] = bitmap;
            }
            if (gen != _generation) return;
            if (bitmap is null) continue;
            var card = _rail.Children.OfType<Border>().FirstOrDefault(c => ReferenceEquals(c.Tag, item));
            if (card?.Child is StackPanel { Children: [_, Border preview, _] })
            {
                preview.Child = new Image { Source = bitmap, Stretch = Stretch.UniformToFill };
            }
        }
    }
}

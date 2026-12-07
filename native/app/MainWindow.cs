using System.Collections;
using System.Collections.ObjectModel;
using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Controls.Templates;
using Avalonia.Data;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Markup.Xaml.MarkupExtensions;
using Avalonia.Media.Imaging;
using Avalonia.Styling;
using Avalonia.Threading;
using Avalonia.VisualTree;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>One row of the Details view.</summary>
public sealed class Row(Entry entry)
{
    public Entry Entry { get; } = entry;
    public string Name => Entry.Name;
    public Bitmap? Icon { get; } = Icons.For(entry);
    public string Modified { get; } = Formatting.Date(entry.Mtime);
    public string Kind { get; } = Formatting.Kind(entry);
    public string SizeText { get; } = entry.IsDir ? "" : Formatting.Size(entry.Size);
    public double Opacity => Entry.Hidden ? 0.55 : 1.0;
}

/// <summary>A navigation-pane row.</summary>
public sealed record Place(string Name, string Path, Bitmap? Icon, bool Separator = false);

/// <summary>Sorts with folders kept together, as Explorer does.</summary>
internal sealed class FoldersFirst(Comparison<Row> compare) : IComparer
{
    public int Compare(object? x, object? y)
    {
        if (x is not Row a || y is not Row b) return 0;
        if (a.Entry.IsDir != b.Entry.IsDir) return a.Entry.IsDir ? -1 : 1;
        int c = compare(a, b);
        return c != 0 ? c : Native.NaturalOrder.Compare(a.Name, b.Name);
    }
}

/// <summary>
/// One tab: a folder with its own history, selection and search. The window
/// has one file list; switching tabs swaps this state in and out of it.
/// </summary>
internal sealed class Tab
{
    public List<string> History { get; } = [];
    public int Index = -1;
    public string Path;
    public HashSet<string> Selection = [];
    public string Search = "";
    /// <summary>Home's Recent / Favorites / Shared pill.</summary>
    public string HomeWhich = "recent";
    public readonly TextBlock Title = new() { VerticalAlignment = VerticalAlignment.Center, FontSize = 12.5, MaxWidth = 170, TextTrimming = TextTrimming.CharacterEllipsis };
    public readonly Image Icon = new() { Width = 16, Height = 16 };
    public Border Header = null!;

    public Tab(string path) => Path = path;
}

public sealed class MainWindow : Window
{
    private static readonly bool IsMac = OperatingSystem.IsMacOS();
    private static readonly KeyModifiers Cmd = IsMac ? KeyModifiers.Meta : KeyModifiers.Control;

    private readonly TextBox _address = new() { VerticalContentAlignment = VerticalAlignment.Center };
    private readonly TextBox _search = new() { Width = 260, Watermark = "Search", VerticalContentAlignment = VerticalAlignment.Center, InnerRightContent = new Border { Margin = new Thickness(0, 0, 10, 0), Opacity = 0.7, Child = Glyphs.Icon("search") } };
    private readonly Button _back, _forward, _up, _refresh;
    private readonly Button _paste;
    private readonly List<Tab> _tabs = [];
    private Tab? _active;
    private readonly StackPanel _tabStrip = new() { Orientation = Orientation.Horizontal, Spacing = 2, VerticalAlignment = VerticalAlignment.Bottom };
    private readonly PreviewPane _preview = new() { IsVisible = false };
    private readonly HomeView _home = new() { IsVisible = false };
    private readonly ToggleButton _previewToggle = new() { Content = Glyphs.Labelled("previewPane", "Preview pane"), Padding = new Thickness(10, 4) };
    private readonly ToggleButton _hiddenToggle = new() { Content = Glyphs.Labelled("view", "Hidden items"), Padding = new Thickness(10, 4) };
    private Grid _body = null!;
    private double _previewWidth = 300;
    private readonly DispatcherTimer _previewDebounce;
    private int _loadGeneration;
    private readonly DataGrid _grid;
    private readonly ListBox _sidebar = new();
    private readonly TextBlock _status = new() { VerticalAlignment = VerticalAlignment.Center, FontSize = 12 };
    private readonly TextBlock _notice = new() { VerticalAlignment = VerticalAlignment.Center, FontSize = 12, TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly TextBlock _empty = new() { HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 48, 0, 0), Opacity = 0.7, TextWrapping = TextWrapping.Wrap, IsVisible = false };

    private List<string> _history = [];
    private int _historyIndex = -1;
    private string _path = "/";
    private List<Entry> _entries = [];
    private readonly ObservableCollection<Row> _rows = [];
    private bool _showHidden;
    private (List<string> Paths, bool Cut) _clipboard = ([], false);
    private FileSystemWatcher? _watcher;
    private readonly DispatcherTimer _reloadDebounce;
    private bool _syncingSidebar;

    public MainWindow(string startPath)
    {
        Title = "File Explorer";
        Width = 1180;
        Height = 760;
        MinWidth = 680;
        MinHeight = 420;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;

        // Chrome is glassy, content is not — the same call the Electron build makes.
        TransparencyLevelHint = [WindowTransparencyLevel.Mica, WindowTransparencyLevel.AcrylicBlur, WindowTransparencyLevel.Blur];
        Background = Brushes.Transparent;
        ExtendClientAreaToDecorationsHint = true;
        ExtendClientAreaTitleBarHeightHint = 40;

        _back = NavButton("back", "Back (⌘[)", Back);
        _forward = NavButton("forward", "Forward (⌘])", Forward);
        _up = NavButton("up", "Up to parent (⌘↑)", Up);
        _refresh = NavButton("refresh", "Refresh (⌘R)", () => Load(_path, keepSelection: true));
        _paste = CommandButton("paste", "Paste", Paste);

        _grid = BuildGrid();
        Content = BuildLayout();

        _address.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Enter) { e.Handled = true; NavigateTyped(_address.Text ?? ""); }
            else if (e.Key == Key.Escape) { e.Handled = true; _address.Text = AddressFor(_path); FocusList(); }
        };
        _search.TextChanged += (_, _) => ApplyFilter();
        _home.Activate = e => OpenEntries([e]);
        _home.ItemMenu = ItemMenu;
        _home.BackgroundMenu = BackgroundMenu;
        _home.SelectionChanged += () => { UpdateStatus(); SchedulePreview(); };
        _search.KeyDown += (_, e) => { if (e.Key == Key.Escape) { _search.Text = ""; FocusList(); } };
        _sidebar.SelectionChanged += (_, _) =>
        {
            if (!_syncingSidebar && _sidebar.SelectedItem is Place { Separator: false } p) Navigate(p.Path);
        };

        _reloadDebounce = new DispatcherTimer(TimeSpan.FromMilliseconds(260), DispatcherPriority.Background, (_, _) =>
        {
            _reloadDebounce!.Stop();
            Load(_path, keepSelection: true);
        });

        _previewDebounce = new DispatcherTimer(TimeSpan.FromMilliseconds(90), DispatcherPriority.Background, (_, _) =>
        {
            _previewDebounce!.Stop();
            UpdatePreview();
        });

        AddHandler(KeyDownEvent, OnKeyDown, RoutingStrategies.Tunnel);
        NewTab(startPath);
        Opened += (_, _) => FocusList();
    }

    /* ============================================================ layout */

    private Control BuildLayout()
    {
        // Row 0: title bar with the tabs. macOS draws the traffic lights at the left.
        var newTab = new Button
        {
            Content = Glyphs.Icon("add"),
            Width = 30,
            Height = 28,
            Padding = new Thickness(0),
            Margin = new Thickness(4, 0, 0, 2),
            VerticalAlignment = VerticalAlignment.Bottom,
            HorizontalContentAlignment = HorizontalAlignment.Center,
            VerticalContentAlignment = VerticalAlignment.Center,
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
        };
        ToolTip.SetTip(newTab, IsMac ? "New tab (⌘T)" : "New tab (Ctrl+T)");
        AutomationProperties.SetName(newTab, "New tab");
        newTab.Click += (_, _) => NewTab(HomeView.Path);
        var tab = new Border
        {
            Padding = new Thickness(IsMac ? 84 : 8, 6, 8, 0),
            Child = new StackPanel { Orientation = Orientation.Horizontal, Children = { _tabStrip, newTab } },
        };
        // The strip is a shade darker than the toolbar, so the current tab reads as part of it.
        tab.Bind(Border.BackgroundProperty, tab.GetResourceObservable("SystemControlBackgroundChromeMediumBrush"));
        // Its empty space still moves the window, and a double-click zooms it, like a title bar.
        tab.PointerPressed += (_, e) =>
        {
            if (e.Source != tab || !e.GetCurrentPoint(tab).Properties.IsLeftButtonPressed) return;
            if (e.ClickCount == 2) WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
            else BeginMoveDrag(e);
        };
        Styles.Add(new Style(x => x.OfType<Border>().Class("tab"))
        {
            Setters = { new Setter(Border.BackgroundProperty, Brushes.Transparent) },
        });
        Styles.Add(new Style(x => x.OfType<Border>().Class("tab").Class(":pointerover"))
        {
            Setters = { new Setter(Border.BackgroundProperty, new SolidColorBrush(Colors.Gray, 0.18)) },
        });
        Styles.Add(new Style(x => x.OfType<Border>().Class("tab").Class("active"))
        {
            Setters = { new Setter(Border.BackgroundProperty, new DynamicResourceExtension("SystemControlBackgroundChromeMediumLowBrush")) },
        });

        // Row 1: navigation and the address/search boxes.
        var nav = new Grid
        {
            ColumnDefinitions = new ColumnDefinitions("Auto,*,Auto"),
            Margin = new Thickness(8, 6, 8, 6),
        };
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Children = { _back, _forward, _up, _refresh } };
        Grid.SetColumn(_address, 1);
        _address.Margin = new Thickness(8, 0);
        Grid.SetColumn(_search, 2);
        nav.Children.Add(buttons);
        nav.Children.Add(_address);
        nav.Children.Add(_search);

        // Row 2: the command bar.
        var commands = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Spacing = 4,
            Margin = new Thickness(8, 0, 8, 6),
            Children =
            {
                CommandButton("newItem", "New folder", NewFolder),
                Divider(),
                CommandButton("cut", "Cut", () => CopySelection(cut: true)),
                CommandButton("copy", "Copy", () => CopySelection(cut: false)),
                _paste,
                CommandButton("rename", "Rename", Rename),
                CommandButton("delete", "Delete", () => Delete(permanent: false)),
                Divider(),
                CommandButton("terminal", "Open in Terminal", OpenTerminal),
                CommandButton("properties", "Properties", ShowProperties),
            },
        };
        _hiddenToggle.IsCheckedChanged += (_, _) => { _showHidden = _hiddenToggle.IsChecked == true; Load(_path, keepSelection: true); };
        _previewToggle.IsCheckedChanged += (_, _) => ShowPreviewPane(_previewToggle.IsChecked == true);
        AutomationProperties.SetName(_previewToggle, "Preview pane");
        AutomationProperties.SetName(_hiddenToggle, "Hidden items");
        ToolTip.SetTip(_previewToggle, IsMac ? "Preview pane (⌥P)" : "Preview pane (Alt+P)");
        ToolTip.SetTip(_hiddenToggle, IsMac ? "Hidden items (⌘⇧.)" : "Hidden items (Ctrl+Shift+.)");
        var toggles = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Spacing = 4,
            Margin = new Thickness(0, 0, 8, 6),
            Children = { _previewToggle, _hiddenToggle },
        };
        var commandRow = new DockPanel { LastChildFill = true };
        DockPanel.SetDock(toggles, Dock.Right);
        commandRow.Children.Add(toggles);
        commandRow.Children.Add(commands);

        // Row 3: navigation pane | file list.
        _sidebar.ItemsSource = Places();
        _sidebar.ItemTemplate = new FuncDataTemplate<Place>((place, _) => place is null ? new Panel() : place.Separator
            ? new Separator { Margin = new Thickness(0, 4), IsHitTestVisible = false }
            : new StackPanel
            {
                Orientation = Orientation.Horizontal,
                Spacing = 10,
                Children =
                {
                    new Image { Source = place.Icon, Width = 16, Height = 16 },
                    new TextBlock { Text = place.Name, VerticalAlignment = VerticalAlignment.Center },
                },
            });
        _sidebar.Background = Brushes.Transparent;
        _sidebar.Margin = new Thickness(4, 4, 0, 4);

        var listHost = new Panel { Children = { _grid, _empty, _home } };
        var listBorder = new Border { CornerRadius = new CornerRadius(8, 0, 0, 0), ClipToBounds = true, Child = listHost };
        listBorder.Bind(Border.BackgroundProperty, listBorder.GetResourceObservable("SystemRegionBrush"));

        // Navigation pane | list | preview pane (the last two columns are 0 wide until shown).
        var body = _body = new Grid { ColumnDefinitions = new ColumnDefinitions("220,4,*,0,0") };
        var splitter = new GridSplitter { Background = Brushes.Transparent, ResizeDirection = GridResizeDirection.Columns };
        var previewSplitter = new GridSplitter { Background = Brushes.Transparent, ResizeDirection = GridResizeDirection.Columns };
        _preview.Bind(Border.BackgroundProperty, _preview.GetResourceObservable("SystemRegionBrush"));
        _preview.CornerRadius = new CornerRadius(0, 8, 0, 0);
        Grid.SetColumn(splitter, 1);
        Grid.SetColumn(listBorder, 2);
        Grid.SetColumn(previewSplitter, 3);
        Grid.SetColumn(_preview, 4);
        body.Children.Add(_sidebar);
        body.Children.Add(splitter);
        body.Children.Add(listBorder);
        body.Children.Add(previewSplitter);
        body.Children.Add(_preview);

        // Row 4: status bar.
        var status = new DockPanel { Margin = new Thickness(12, 4), Height = 22 };
        DockPanel.SetDock(_status, Dock.Left);
        _notice.Margin = new Thickness(24, 0, 0, 0);
        status.Children.Add(_status);
        status.Children.Add(_notice);

        var root = new Grid { RowDefinitions = new RowDefinitions("40,Auto,Auto,*,Auto") };
        Grid.SetRow(tab, 0);
        Grid.SetRow(nav, 1);
        Grid.SetRow(commandRow, 2);
        Grid.SetRow(body, 3);
        Grid.SetRow(status, 4);
        root.Children.Add(tab);
        root.Children.Add(nav);
        root.Children.Add(commandRow);
        root.Children.Add(body);
        root.Children.Add(status);

        // A faint tint over the window material, so text stays legible on any wallpaper.
        var chrome = new Border { Child = root };
        chrome.Bind(Border.BackgroundProperty, chrome.GetResourceObservable("SystemControlBackgroundChromeMediumLowBrush"));
        chrome.Opacity = 1;
        return chrome;
    }

    private DataGrid BuildGrid()
    {
        var grid = new DataGrid
        {
            ItemsSource = _rows,
            IsReadOnly = true,
            AutoGenerateColumns = false,
            SelectionMode = DataGridSelectionMode.Extended,
            CanUserResizeColumns = true,
            CanUserSortColumns = true,
            CanUserReorderColumns = true,
            GridLinesVisibility = DataGridGridLinesVisibility.None,
            HeadersVisibility = DataGridHeadersVisibility.Column,
            RowHeight = 30,
            Background = Brushes.Transparent,
        };

        var name = new DataGridTemplateColumn
        {
            Header = "Name",
            Width = new DataGridLength(340),
            SortMemberPath = "Name",
            CustomSortComparer = new FoldersFirst((a, b) => Native.NaturalOrder.Compare(a.Name, b.Name)),
            CellTemplate = new FuncDataTemplate<Row>((_, _) => new StackPanel
            {
                Orientation = Orientation.Horizontal,
                Spacing = 8,
                Margin = new Thickness(10, 0, 0, 0),
                [!OpacityProperty] = new Binding(nameof(Row.Opacity)),
                Children =
                {
                    new Image { Width = 16, Height = 16, [!Image.SourceProperty] = new Binding(nameof(Row.Icon)) },
                    new TextBlock { VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis, [!TextBlock.TextProperty] = new Binding(nameof(Row.Name)) },
                },
            }),
        };
        grid.Columns.Add(name);
        grid.Columns.Add(new DataGridTextColumn
        {
            Header = "Date modified", Width = new DataGridLength(170), Binding = new Binding(nameof(Row.Modified)),
            SortMemberPath = "Modified",
            CustomSortComparer = new FoldersFirst((a, b) => a.Entry.Mtime.CompareTo(b.Entry.Mtime)),
        });
        grid.Columns.Add(new DataGridTextColumn
        {
            Header = "Type", Width = new DataGridLength(190), Binding = new Binding(nameof(Row.Kind)),
            SortMemberPath = "Kind",
            CustomSortComparer = new FoldersFirst((a, b) => string.Compare(a.Kind, b.Kind, StringComparison.CurrentCultureIgnoreCase)),
        });
        grid.Columns.Add(new DataGridTextColumn
        {
            Header = "Size", Width = new DataGridLength(110), Binding = new Binding(nameof(Row.SizeText)),
            SortMemberPath = "SizeText",
            CustomSortComparer = new FoldersFirst((a, b) => a.Entry.Size.CompareTo(b.Entry.Size)),
            CellStyleClasses = { "size" },
        });

        grid.DoubleTapped += (_, e) =>
        {
            if (e.Source is Visual v && v.FindAncestorOfType<DataGridRow>() is not null) OpenSelection();
        };
        grid.SelectionChanged += (_, _) => { UpdateStatus(); SchedulePreview(); };
        // Middle-click a folder: open it in a new tab behind this one, as Explorer does.
        grid.AddHandler(PointerPressedEvent, (_, e) =>
        {
            if (!e.GetCurrentPoint(grid).Properties.IsMiddleButtonPressed) return;
            if (e.Source is Visual v && v.FindAncestorOfType<DataGridRow>()?.DataContext is Row { Entry.IsDir: true } row
                && Formatting.Family(row.Entry) == "folder")
            {
                e.Handled = true;
                NewTab(row.Entry.Path, activate: false);
            }
        }, RoutingStrategies.Tunnel);
        grid.ContextRequested += (_, e) =>
        {
            grid.ContextMenu = Selected().Count > 0 ? ItemMenu() : BackgroundMenu();
        };
        return grid;
    }

    private static Button NavButton(string glyph, string tip, Action action)
    {
        var b = new Button
        {
            Content = Glyphs.Icon(glyph),
            Width = 34,
            Height = 30,
            Padding = new Thickness(0),
            HorizontalContentAlignment = HorizontalAlignment.Center,
            VerticalContentAlignment = VerticalAlignment.Center,
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
        };
        ToolTip.SetTip(b, tip);
        // Glyph-only: give screen readers the words.
        AutomationProperties.SetName(b, tip.Split(" (")[0]);
        b.Click += (_, _) => action();
        return b;
    }

    private static Button CommandButton(string glyph, string text, Action action)
    {
        var b = new Button
        {
            Content = Glyphs.Labelled(glyph, text),
            [AutomationProperties.NameProperty] = text,
            Padding = new Thickness(10, 4),
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
        };
        b.Click += (_, _) => action();
        return b;
    }

    private static Control Divider() => new Border { Width = 1, Margin = new Thickness(4, 6), Background = new SolidColorBrush(Colors.Gray, 0.35) };

    private static List<Place> Places()
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string In(string name) => Path.Combine(home, name);
        var list = new List<Place>
        {
            new("Home", HomeView.Path, Icons.Get("folders/explorer")),
            new("", "", null, Separator: true),
            new(Path.GetFileName(home), home, Icons.Get("folders/user")),
            new("Desktop", In("Desktop"), Icons.ForPlace("desktop")),
            new("Downloads", In("Downloads"), Icons.ForPlace("downloads")),
            new("Documents", In("Documents"), Icons.ForPlace("documents")),
            new("Pictures", In("Pictures"), Icons.ForPlace("pictures")),
            new("Music", In("Music"), Icons.ForPlace("music")),
            new("Videos", In("Movies"), Icons.ForPlace("videos")),
            new("", "", null, Separator: true),
        };
        // Cloud drives live in ~/Library/CloudStorage as "<Provider>-<account>".
        var cloud = In("Library/CloudStorage");
        var cloudPlaces = new List<(string Label, string Raw, string Dir)>();
        if (Directory.Exists(cloud))
        {
            foreach (var dir in Directory.EnumerateDirectories(cloud).OrderBy(d => d))
            {
                var raw = Path.GetFileName(dir);
                var provider = raw.Split('-')[0];
                var label = provider switch
                {
                    "GoogleDrive" => "Google Drive",
                    "OneDrive" => "OneDrive",
                    "ProtonDrive" => "Proton Drive",
                    "Dropbox" => "Dropbox",
                    _ => provider,
                };
                cloudPlaces.Add((label, raw, dir));
            }
            // Several folders can share a provider (two accounts, or a provider's
            // dated duplicate). Tell them apart by what differs: the "(…)" suffix
            // the provider added, or else the account.
            foreach (var group in cloudPlaces.GroupBy(c => c.Label))
            {
                var many = group.Count() > 1;
                foreach (var (label, raw, dir) in group)
                {
                    var name = label;
                    if (many)
                    {
                        var dated = System.Text.RegularExpressions.Regex.Match(raw, @"\(([^)]*)\)\s*$");
                        if (dated.Success) name = $"{label} ({dated.Groups[1].Value})";
                        else if (group.Any(o => o.Raw != raw && !System.Text.RegularExpressions.Regex.IsMatch(o.Raw, @"\(([^)]*)\)\s*$")))
                        {
                            var dash = raw.IndexOf('-');
                            var account = dash < 0 ? raw : raw[(dash + 1)..];
                            if (account.EndsWith("-folder")) account = account[..^7];
                            name = $"{label} ({account})";
                        }
                    }
                    list.Add(new(name, dir, CloudIcon(raw)));
                }
            }
        }
        var icloud = In("Library/Mobile Documents/com~apple~CloudDocs");
        if (Directory.Exists(icloud)) list.Add(new("iCloud Drive", icloud, CloudIcon("iCloud")));
        list.Add(new("Applications", "/Applications", Icons.Get("folders/options")));
        list.Add(new("Macintosh HD", "/", Icons.Get("devices/drives/windows")));
        list.Add(new("", "", null, Separator: true));
        list.Add(new("Recycle Bin", Platform.TrashDir, Icons.Get(TrashHasItems() ? "objects/recyclebinfull" : "objects/recyclebinempty")));
        return list;
    }

    /// <summary>The provider's own app icon (src/main/cloud.js), or the pack's cloud folder.</summary>
    private static Bitmap? CloudIcon(string folderName)
    {
        string[] apps = folderName.Split('-')[0] switch
        {
            "iCloud" =>
            [
                "/System/Library/PrivateFrameworks/CloudDocs.framework/PlugIns/com.apple.CloudDocs.iCloudDriveFileProvider.appex",
                "/System/Library/PrivateFrameworks/CloudDocs.framework/PlugIns/com.apple.CloudDocs.iCloudDriveFileProviderManaged.appex",
            ],
            "GoogleDrive" => ["/Applications/Google Drive.app", "/Applications/Backup and Sync from Google.app"],
            "ProtonDrive" => ["/Applications/Proton Drive.app"],
            "OneDrive" => ["/Applications/OneDrive.app"],
            "Dropbox" => ["/Applications/Dropbox.app"],
            "Box" => ["/Applications/Box.app"],
            _ => [],
        };
        foreach (var app in apps)
        {
            if (Directory.Exists(app) && Icons.FromFinder(app) is { } icon) return icon;
        }
        return Icons.Get("folders/onedrive");
    }

    private static bool TrashHasItems()
    {
        try
        {
            return Directory.EnumerateFileSystemEntries(Platform.TrashDir).Any(p => Path.GetFileName(p) != ".DS_Store");
        }
        catch
        {
            return false;   // no Full Disk Access: show it empty
        }
    }

    /* ======================================================== navigation */

    private bool OnHome => _path == HomeView.Path;

    private void Navigate(string path, bool pushHistory = true)
    {
        if (path != HomeView.Path) path = Path.GetFullPath(path);
        if (pushHistory)
        {
            if (_historyIndex < _history.Count - 1) _history.RemoveRange(_historyIndex + 1, _history.Count - _historyIndex - 1);
            if (_history.Count == 0 || _history[^1] != path) _history.Add(path);
            _historyIndex = _history.Count - 1;
        }
        _search.Text = "";
        Load(path, keepSelection: false);
    }

    private void Back()
    {
        if (_historyIndex <= 0) return;
        _historyIndex--;
        Navigate(_history[_historyIndex], pushHistory: false);
    }

    private void Forward()
    {
        if (_historyIndex >= _history.Count - 1) return;
        _historyIndex++;
        Navigate(_history[_historyIndex], pushHistory: false);
    }

    private void Up()
    {
        if (OnHome) return;
        var parent = Path.GetDirectoryName(_path.TrimEnd('/'));
        if (!string.IsNullOrEmpty(parent)) Navigate(parent);
        else if (_path != "/") Navigate("/");
    }

    /// <summary>Accepts ~, $HOME, relative paths and file paths (which open the file).</summary>
    private void NavigateTyped(string input)
    {
        var text = input.Trim();
        if (text.Equals("Home", StringComparison.OrdinalIgnoreCase) || text == HomeView.Path)
        {
            Navigate(HomeView.Path);
            FocusList();
            return;
        }
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (text == "~" || text.StartsWith("~/")) text = home + text[1..];
        if (text.StartsWith("$HOME")) text = home + text[5..];
        // Relative to the folder you're in; Home has none, so the home folder stands in.
        if (!text.StartsWith('/')) text = Path.Combine(OnHome ? home : _path, text);
        text = Path.GetFullPath(text);

        var stat = Core.Stat(text);
        if (!stat.Ok || stat.Entry is null)
        {
            Notice(stat.Error ?? "Location not available.", error: true);
            _address.Text = AddressFor(_path);
            return;
        }
        if (stat.Entry.IsDir) Navigate(text);
        else
        {
            Navigate(Path.GetDirectoryName(text)!);
            OpenFile(text);
        }
        FocusList();
    }

    /// <summary>Read <paramref name="path"/> off the UI thread and show it.</summary>
    private async void Load(string path, bool keepSelection, HashSet<string>? select = null)
    {
        var keep = select ?? (keepSelection ? Selected().Select(e => e.Path).ToHashSet() : []);
        var showHidden = _showHidden;
        var generation = ++_loadGeneration;
        if (path == HomeView.Path)
        {
            ShowHome(keep);
            return;
        }
        var listing = await Task.Run(() => Core.ListDir(path, showHidden));
        // A newer navigation, or a switch to another tab, superseded this one.
        if (generation != _loadGeneration || _active is null) return;

        _path = listing.Path;
        _entries = listing.Entries;
        _home.IsVisible = false;
        _grid.IsVisible = true;
        _address.Text = _path;
        var place = PlaceFor(_path);
        var title = place?.Name ?? TitleFor(_path);
        _active.Path = _path;
        _active.Title.Text = title;
        _active.Icon.Source = place?.Icon ?? Icons.Get("folders/folder");
        ToolTip.SetTip(_active.Header, _path);
        Title = $"{title} — File Explorer";
        _back.IsEnabled = _historyIndex > 0;
        _forward.IsEnabled = _historyIndex < _history.Count - 1;
        _up.IsEnabled = _path != "/";
        SyncSidebar();

        if (!listing.Ok)
        {
            _empty.Text = listing.Code is "EPERM" or "EACCES"
                ? $"{listing.Error}\n\nOn macOS, grant File Explorer Full Disk Access in System Settings ▸ Privacy & Security."
                : listing.Error;
        }
        ApplyFilter(keep);
        Watch(_path);
        Notice("");
        SchedulePreview();
    }

    /// <summary>Home replaces the file list; it reads its own lists from the core.</summary>
    private void ShowHome(HashSet<string> keep)
    {
        if (_active is null) return;
        _path = HomeView.Path;
        _entries = [];
        _rows.Clear();
        _empty.IsVisible = false;
        _grid.IsVisible = false;
        _home.IsVisible = true;
        _address.Text = AddressFor(_path);
        _active.Path = _path;
        _active.Title.Text = "Home";
        _active.Icon.Source = Icons.Get("folders/explorer");
        ToolTip.SetTip(_active.Header, "Home");
        Title = "Home — File Explorer";
        _back.IsEnabled = _historyIndex > 0;
        _forward.IsEnabled = _historyIndex < _history.Count - 1;
        _up.IsEnabled = false;
        SyncSidebar();
        _watcher?.Dispose();
        _watcher = null;
        _home.Show(_active.HomeWhich, _search.Text ?? "", keep);
        Notice("");
    }

    private static string AddressFor(string path) => path == HomeView.Path ? "Home" : path;

    private void FocusList()
    {
        if (OnHome) _home.Focus();
        else _grid.Focus();
    }

    private static string TitleFor(string path)
    {
        if (path == HomeView.Path) return "Home";
        if (path == Platform.TrashDir) return "Recycle Bin";
        if (path == "/") return "Macintosh HD";
        return Path.GetFileName(path);
    }

    private Place? PlaceFor(string path) =>
        (_sidebar.ItemsSource as IEnumerable<Place>)?.FirstOrDefault(p => !p.Separator && p.Path == path);


    /* ============================================================== tabs */

    private void NewTab(string path, bool activate = true)
    {
        var tab = new Tab(path);
        tab.Title.Text = TitleFor(path);
        tab.Icon.Source = Icons.Get("folders/folder");
        tab.Header = TabHeader(tab);
        ToolTip.SetTip(tab.Header, path);
        // New tabs open beside the current one.
        int at = _active is null ? _tabs.Count : _tabs.IndexOf(_active) + 1;
        _tabs.Insert(at, tab);
        _tabStrip.Children.Insert(at, tab.Header);
        if (activate || _active is null) Activate(tab);
        else Notice($"Opened “{tab.Title.Text}” in a new tab.");
    }

    private Border TabHeader(Tab tab)
    {
        var close = new Button
        {
            Content = Glyphs.Icon("close", 12),
            Width = 22,
            Height = 22,
            Padding = new Thickness(0),
            Margin = new Thickness(6, 0, 0, 0),
            HorizontalContentAlignment = HorizontalAlignment.Center,
            VerticalContentAlignment = VerticalAlignment.Center,
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
            VerticalAlignment = VerticalAlignment.Center,
        };
        ToolTip.SetTip(close, IsMac ? "Close tab (⌘W)" : "Close tab (Ctrl+W)");
        AutomationProperties.SetName(close, "Close tab");
        close.Click += (_, e) => { e.Handled = true; CloseTab(tab); };

        var content = new DockPanel { LastChildFill = true };
        DockPanel.SetDock(close, Dock.Right);
        content.Children.Add(close);
        content.Children.Add(new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Children = { tab.Icon, tab.Title } });

        var header = new Border
        {
            Height = 34,
            MinWidth = 140,
            Padding = new Thickness(12, 0, 6, 0),
            CornerRadius = new CornerRadius(8, 8, 0, 0),
            Child = content,
            Classes = { "tab" },
        };
        header.PointerPressed += (_, e) =>
        {
            var point = e.GetCurrentPoint(header).Properties;
            if (point.IsMiddleButtonPressed) CloseTab(tab);
            else if (point.IsLeftButtonPressed) Activate(tab);
            e.Handled = true;
        };
        return header;
    }

    /// <summary>Put the current tab's state away and bring <paramref name="tab"/>'s in.</summary>
    private void Activate(Tab tab)
    {
        if (_active == tab) return;
        if (_active is not null)
        {
            _active.Index = _historyIndex;
            _active.Path = _path;
            _active.Selection = Selected().Select(e => e.Path).ToHashSet();
            _active.Search = _search.Text ?? "";
            if (OnHome) _active.HomeWhich = _home.Which;
        }
        _active = tab;
        foreach (var t in _tabs) t.Header.Classes.Set("active", t == tab);
        _history = tab.History;
        _historyIndex = tab.Index;

        if (tab.History.Count == 0)
        {
            Navigate(tab.Path);
            return;
        }
        _search.Text = tab.Search;
        Load(tab.Path, keepSelection: false, select: tab.Selection);
    }

    private void CloseTab(Tab? tab)
    {
        if (tab is null) return;
        if (_tabs.Count == 1)
        {
            Close();
            return;
        }
        int index = _tabs.IndexOf(tab);
        _tabs.RemoveAt(index);
        _tabStrip.Children.Remove(tab.Header);
        if (tab == _active)
        {
            _active = null;   // nothing to save: the tab is gone
            Activate(_tabs[Math.Min(index, _tabs.Count - 1)]);
        }
    }

    private void CycleTab(int step)
    {
        if (_active is null || _tabs.Count < 2) return;
        int i = (_tabs.IndexOf(_active) + step + _tabs.Count) % _tabs.Count;
        Activate(_tabs[i]);
    }

    /* ======================================================= preview pane */

    private void ShowPreviewPane(bool show)
    {
        var columns = _body.ColumnDefinitions;
        if (!show && columns[4].ActualWidth > 0) _previewWidth = columns[4].ActualWidth;
        columns[3].Width = new GridLength(show ? 4 : 0);
        columns[4].Width = new GridLength(show ? _previewWidth : 0);
        columns[4].MinWidth = show ? 200 : 0;
        _preview.IsVisible = show;
        if (show) UpdatePreview();
    }

    private void SchedulePreview()
    {
        if (!_preview.IsVisible) return;
        _previewDebounce.Stop();
        _previewDebounce.Start();
    }

    private void UpdatePreview()
    {
        if (!_preview.IsVisible) return;
        var folder = Core.Stat(_path).Entry;
        if (folder is not null && PlaceFor(_path) is { } place) folder = folder with { Name = place.Name };
        _preview.Show(Selected(), folder, _showHidden);
    }

    private void SyncSidebar()
    {
        _syncingSidebar = true;
        _sidebar.SelectedItem = (_sidebar.ItemsSource as IEnumerable<Place>)?.FirstOrDefault(p => !p.Separator && p.Path == _path);
        _syncingSidebar = false;
    }

    /// <summary>Filter by the search box (as-you-type, current folder) and repaint.</summary>
    private void ApplyFilter(HashSet<string>? keep = null)
    {
        if (OnHome)
        {
            _home.Filter(_search.Text ?? "");
            return;
        }
        keep ??= Selected().Select(e => e.Path).ToHashSet();
        var query = _search.Text?.Trim() ?? "";
        IEnumerable<Entry> view = _entries;
        if (query.Length > 0) view = view.Where(e => e.Name.Contains(query, StringComparison.CurrentCultureIgnoreCase));
        var ordered = view.OrderBy(e => e.IsDir ? 0 : 1).ThenBy(e => e.Name, Native.NaturalOrder.Instance).ToList();

        _rows.Clear();
        foreach (var e in ordered) _rows.Add(new Row(e));

        _empty.IsVisible = _rows.Count == 0;
        if (_rows.Count == 0 && string.IsNullOrEmpty(_empty.Text) || query.Length > 0 && _rows.Count == 0)
            _empty.Text = query.Length > 0 ? "No items match your search." : "This folder is empty.";
        if (_entries.Count > 0 && _rows.Count > 0) _empty.Text = "";

        foreach (var row in _rows.Where(r => keep.Contains(r.Entry.Path))) _grid.SelectedItems.Add(row);
        UpdateStatus();
    }

    /// <summary>Refresh when the folder changes on disk, debounced for bulk changes.</summary>
    private void Watch(string path)
    {
        _watcher?.Dispose();
        _watcher = null;
        try
        {
            var w = new FileSystemWatcher(path) { IncludeSubdirectories = false, EnableRaisingEvents = true };
            FileSystemEventHandler changed = (_, _) => Dispatcher.UIThread.Post(() => { _reloadDebounce.Stop(); _reloadDebounce.Start(); });
            w.Created += changed;
            w.Deleted += changed;
            w.Renamed += (s, e) => changed(s, e);
            _watcher = w;
        }
        catch
        {
            // Unwatchable (permissions, special volume): manual refresh still works.
        }
    }

    /* ========================================================== commands */

    private List<Entry> Selected() => OnHome ? _home.Selected() : _grid.SelectedItems.OfType<Row>().Select(r => r.Entry).ToList();

    private void OpenSelection() => OpenEntries(Selected());

    private void OpenEntries(List<Entry> items)
    {
        if (items.Count == 0) return;
        if (items[0].IsDir && !items[0].Name.EndsWith(".app", StringComparison.OrdinalIgnoreCase))
        {
            Navigate(items[0].Path);
            return;
        }
        foreach (var e in items.Where(e => !e.IsDir || e.Name.EndsWith(".app", StringComparison.OrdinalIgnoreCase)))
            OpenFile(e.Path);
        // Home's Recent list reorders around what was just opened.
        if (OnHome) _home.Refresh();
    }

    /// <summary>Open with the default app and remember it for Home's Recent list.</summary>
    private void OpenFile(string path)
    {
        if (Platform.Open(path) is { } err)
        {
            Notice(err, error: true);
            return;
        }
        try { Core.Home.PushRecent(path); }
        catch { /* recents are best-effort */ }
    }

    /// <summary>Commands that work on "the current folder" have none on Home.</summary>
    private bool NeedsFolder()
    {
        if (!OnHome) return false;
        Notice("Open a folder to do that.");
        return true;
    }

    /// <summary>Show the item in its folder, selected.</summary>
    private void OpenLocation(Entry e)
    {
        var dir = Path.GetDirectoryName(e.Path);
        if (dir is null) return;
        if (_historyIndex < _history.Count - 1) _history.RemoveRange(_historyIndex + 1, _history.Count - _historyIndex - 1);
        _history.Add(dir);
        _historyIndex = _history.Count - 1;
        _search.Text = "";
        Load(dir, keepSelection: false, select: [e.Path]);
    }

    private void ToggleFavorites(List<Entry> items)
    {
        if (items.Count == 0) return;
        bool remove = items.All(e => Core.Home.IsFavorite(e.Path));
        foreach (var e in items.Where(e => Core.Home.IsFavorite(e.Path) == remove))
        {
            var r = Core.Home.ToggleFavorite(e.Path);
            if (!r.Ok) { Notice(r.Error ?? "Couldn’t update Favorites.", error: true); return; }
        }
        var label = items.Count == 1 ? $"“{items[0].Name}”" : Formatting.Items(items.Count);
        Notice(remove ? $"Removed {label} from Favorites." : $"Added {label} to Favorites.");
        if (OnHome) _home.Refresh();
    }

    private async void NewFolder()
    {
        if (NeedsFolder()) return;
        var r = Core.CreateFolder(_path, "New folder");
        if (!r.Ok) { Notice(r.Error!, error: true); return; }
        Load(_path, keepSelection: false);
        // Explorer drops you straight into naming it.
        var name = await Dialogs.Prompt(this, "New folder", "Name the new folder.", Path.GetFileName(r.Path!), selectStem: false);
        if (name is not null && name != Path.GetFileName(r.Path!))
        {
            var renamed = Core.Rename(r.Path!, name);
            if (!renamed.Ok) Notice(renamed.Error!, error: true);
        }
        Load(_path, keepSelection: false);
    }

    private async void Rename()
    {
        var items = Selected();
        if (items.Count == 0) return;
        if (items.Count == 1)
        {
            var e = items[0];
            var name = await Dialogs.Prompt(this, "Rename", "", e.Name, selectStem: !e.IsDir);
            if (name is null || name == e.Name) return;
            var r = Core.Rename(e.Path, name);
            if (!r.Ok) Notice(r.Error!, error: true);
            Load(_path, keepSelection: false);
            return;
        }
        // Several at once: Explorer's "Name (1)", "Name (2)"…, each keeping its extension.
        var first = items[0];
        int dot = first.IsDir ? -1 : first.Name.LastIndexOf('.');
        var baseName = await Dialogs.Prompt(this, $"Rename {items.Count} items",
            "Each item gets this name followed by a number, and keeps its own extension.",
            dot > 0 ? first.Name[..dot] : first.Name, selectStem: false);
        if (baseName is null) return;
        var failures = new List<string>();
        for (int i = 0; i < items.Count; i++)
        {
            var e = items[i];
            int d = e.IsDir ? -1 : e.Name.LastIndexOf('.');
            var r = Core.Rename(e.Path, $"{baseName} ({i + 1}){(d > 0 ? e.Name[d..] : "")}");
            if (!r.Ok) failures.Add($"{e.Name}: {r.Error}");
        }
        if (failures.Count > 0) Notice($"Couldn’t rename {Formatting.Items(failures.Count)}. {failures[0]}", error: true);
        Load(_path, keepSelection: false);
    }

    private async void Delete(bool permanent)
    {
        var items = Selected();
        if (items.Count == 0) return;
        var label = items.Count == 1 ? $"\"{items[0].Name}\"" : Formatting.Items(items.Count);
        if (permanent)
        {
            if (!await Dialogs.Confirm(this, "Delete permanently?", $"Are you sure you want to permanently delete {label}? This can’t be undone.", "Delete")) return;
            var r = Core.DeletePermanently(items.Select(e => e.Path));
            if (!r.Ok) Notice(r.Results.FirstOrDefault(x => !x.Ok)?.Error ?? "Couldn’t delete.", error: true);
        }
        else
        {
            var errors = items.Select(e => Platform.Trash(e.Path)).Where(e => e is not null).ToList();
            Notice(errors.Count > 0 ? errors[0]! : $"Moved {label} to the Recycle Bin.", error: errors.Count > 0);
        }
        Load(_path, keepSelection: false);
    }

    private void CopySelection(bool cut)
    {
        var items = Selected();
        if (items.Count == 0) return;
        _clipboard = (items.Select(e => e.Path).ToList(), cut);
        Notice(cut ? $"Cut {Formatting.Items(items.Count)}." : $"Copied {Formatting.Items(items.Count)}.");
        UpdateStatus();
    }

    private async void Paste()
    {
        var (paths, cut) = _clipboard;
        if (paths.Count == 0 || NeedsFolder()) return;
        using var job = new Core.Job();
        var card = new Dialogs.TransferCard(this, $"{(cut ? "Moving" : "Copying")} {Formatting.Items(paths.Count)}", job.Cancel);
        var progress = new Progress<TransferProgress>(card.Update);
        var result = await Core.TransferAsync(cut, paths, _path, job, progress);
        card.Close();

        var failed = result.Results.Where(r => !r.Ok).ToList();
        if (failed.Count > 0) Notice($"Couldn’t {(cut ? "move" : "copy")} {Formatting.Items(failed.Count)}. {failed[0].Error}", error: true);
        else if (result.Cancelled) Notice("Cancelled.");
        if (cut)
        {
            // What moved is gone from the clipboard; what didn't stays, as in Explorer.
            var moved = result.Results.Where(r => r.Ok).Select(r => r.Src).ToHashSet();
            var remaining = paths.Where(p => !moved.Contains(p)).ToList();
            _clipboard = (remaining, remaining.Count > 0);
        }
        Load(_path, keepSelection: false);
    }

    private async void CopyPath()
    {
        var items = Selected();
        if (items.Count == 0 || Clipboard is null) return;
        await Clipboard.SetTextAsync(string.Join('\n', items.Select(e => e.Path)));
        Notice(items.Count == 1 ? "Path copied." : $"{items.Count} paths copied.");
    }

    private void Compress()
    {
        var items = Selected();
        if (items.Count == 0 || NeedsFolder()) return;
        var r = Core.Compress(items.Select(e => e.Path), _path);
        Notice(r.Ok ? $"Created {Path.GetFileName(r.Path)}." : r.Error!, error: !r.Ok);
        Load(_path, keepSelection: false);
    }

    private void Extract()
    {
        var zip = Selected().FirstOrDefault(e => !e.IsDir && e.Ext == "zip");
        if (zip is null || NeedsFolder()) return;
        var r = Core.Extract(zip.Path);
        Notice(r.Ok ? $"Extracted to {Path.GetFileName(r.Path)}." : r.Error!, error: !r.Ok);
        Load(_path, keepSelection: false);
    }

    private void OpenTerminal()
    {
        if (NeedsFolder()) return;
        if (Platform.OpenTerminal(_path) is { } err) Notice(err, error: true);
    }

    private async void ShowProperties()
    {
        var items = Selected();
        if (items.Count == 1)
        {
            await Dialogs.Properties(this, items[0]);
            return;
        }
        if (OnHome && items.Count == 0) return;
        var stat = Core.Stat(_path);
        if (items.Count == 0 && stat.Entry is not null)
        {
            await Dialogs.Properties(this, stat.Entry);
            return;
        }
        ulong bytes = (ulong)items.Where(e => !e.IsDir).Sum(e => (decimal)e.Size);
        await Dialogs.Info(this, $"{items.Count} items selected",
            $"Contains:  {items.Count(e => !e.IsDir)} files, {items.Count(e => e.IsDir)} folders\nLocation:  {_path}\nSize of files:  {Formatting.Size(bytes)} ({Formatting.Bytes(bytes)})");
    }

    private async void ShowAbout()
    {
        await Dialogs.Info(this, "File Explorer",
            "Windows 11’s File Explorer, rebuilt natively.\n\n" +
            $"Native preview — Rust core {Core.Version}, C/C++ platform layer, C# Avalonia interface.\n" +
            $".NET {Environment.Version} · {System.Runtime.InteropServices.RuntimeInformation.OSArchitecture}\n\n" +
            "Copyright © 2026 Matthew Coto. MIT License.\nWindows 11 icons from the WindowsIcons pack (HaydenReeve).");
    }

    /* ============================================================= menus */

    /// <summary>The glyph beside a menu command, as the Electron menus show them.</summary>
    private static Control? MenuIcon(string text)
    {
        var glyph = text switch
        {
            "Open in new tab" => "newTab",
            "Open file location" or "Reveal in Finder" or "Show in file manager" => "folder",
            "Cut" => "cut",
            "Copy" => "copy",
            "Paste" => "paste",
            "Add to Favorites" or "Remove from Favorites" => "star",
            "Extract All…" or "Compress to ZIP file" => "compress",
            "Copy as path" => "document",
            "Create shortcut" => "shortcut",
            "Delete" or "Delete permanently…" => "delete",
            "Properties" => "properties",
            "Refresh" => "refresh",
            "Open in Terminal" => "terminal",
            "New folder" => "newItem",
            "New text document" => "document",
            "Clear recent files" => "history",
            "About File Explorer" => "info",
            _ when text.StartsWith("Rename") => "rename",
            _ => null,
        };
        return glyph is null ? null : Glyphs.Icon(glyph);
    }

    private ContextMenu ItemMenu()
    {
        var items = Selected();
        var single = items.Count == 1 ? items[0] : null;
        var menu = new ContextMenu();
        void Add(string text, Action action, string? gesture = null, bool enabled = true)
        {
            var mi = new MenuItem { Header = text, Icon = MenuIcon(text), IsEnabled = enabled, InputGesture = gesture is null ? null : KeyGesture.Parse(gesture) };
            mi.Click += (_, _) => action();
            menu.Items.Add(mi);
        }
        Add("Open", OpenSelection, "Enter");
        if (OnHome && single is not null) Add("Open file location", () => OpenLocation(single));
        if (items.All(e => Formatting.Family(e) == "folder"))
            Add("Open in new tab", () => { foreach (var e in items) NewTab(e.Path, activate: items.Count == 1); });
        menu.Items.Add(new Separator());
        Add("Cut", () => CopySelection(cut: true), IsMac ? "Cmd+X" : "Ctrl+X");
        Add("Copy", () => CopySelection(cut: false), IsMac ? "Cmd+C" : "Ctrl+C");
        Add("Paste", Paste, IsMac ? "Cmd+V" : "Ctrl+V", _clipboard.Paths.Count > 0);
        menu.Items.Add(new Separator());
        var favorites = items.All(e => Core.Home.IsFavorite(e.Path));
        Add(favorites ? "Remove from Favorites" : "Add to Favorites", () => ToggleFavorites(items));
        if (!OnHome && single is { IsDir: false, Ext: "zip" }) Add("Extract All…", Extract);
        if (!OnHome) Add("Compress to ZIP file", Compress);
        Add("Copy as path", CopyPath, IsMac ? "Cmd+Shift+C" : "Ctrl+Shift+C");
        if (!OnHome) Add("Create shortcut", () =>
        {
            foreach (var e in items)
            {
                var r = Core.CreateShortcut(e.Path, _path);
                if (!r.Ok) Notice(r.Error!, error: true);
            }
            Load(_path, keepSelection: false);
        });
        menu.Items.Add(new Separator());
        Add(items.Count > 1 ? $"Rename {items.Count} items…" : "Rename", Rename, "F2");
        Add("Delete", () => Delete(permanent: false), IsMac ? "Cmd+Back" : "Delete");
        Add("Delete permanently…", () => Delete(permanent: true), "Shift+Delete");
        menu.Items.Add(new Separator());
        Add(IsMac ? "Reveal in Finder" : "Show in file manager", () => Platform.Reveal(items[0].Path));
        Add("Properties", ShowProperties, IsMac ? "Cmd+I" : "Alt+Enter");
        return menu;
    }

    private ContextMenu BackgroundMenu()
    {
        var menu = new ContextMenu();
        void Add(string text, Action action, string? gesture = null, bool enabled = true)
        {
            var mi = new MenuItem { Header = text, Icon = MenuIcon(text), IsEnabled = enabled, InputGesture = gesture is null ? null : KeyGesture.Parse(gesture) };
            mi.Click += (_, _) => action();
            menu.Items.Add(mi);
        }
        Add("Refresh", () => Load(_path, keepSelection: true), IsMac ? "Cmd+R" : "F5");
        menu.Items.Add(new Separator());
        if (OnHome)
        {
            if (_home.Which == "recent")
            {
                Add("Clear recent files", () =>
                {
                    var r = Core.Home.ClearRecents();
                    Notice(r.Ok ? "Cleared the files you opened from Recent." : r.Error ?? "Couldn’t clear Recent.", error: !r.Ok);
                    _home.Refresh();
                });
                menu.Items.Add(new Separator());
            }
            Add("About File Explorer", ShowAbout);
            return menu;
        }
        Add("Paste", Paste, IsMac ? "Cmd+V" : "Ctrl+V", _clipboard.Paths.Count > 0);
        Add("Open in Terminal", OpenTerminal);
        menu.Items.Add(new Separator());
        Add("New folder", NewFolder, IsMac ? "Cmd+Shift+N" : "Ctrl+Shift+N");
        Add("New text document", () =>
        {
            var r = Core.CreateFile(_path, "New Text Document.txt");
            if (!r.Ok) Notice(r.Error!, error: true);
            Load(_path, keepSelection: false);
        });
        menu.Items.Add(new Separator());
        Add("Properties", ShowProperties);
        Add("About File Explorer", ShowAbout);
        return menu;
    }

    /* ========================================================= keyboard */

    private void OnKeyDown(object? sender, KeyEventArgs e)
    {
        var mods = e.KeyModifiers;
        bool cmd = mods.HasFlag(Cmd);
        bool shift = mods.HasFlag(KeyModifiers.Shift);

        void Do(Action a) { e.Handled = true; a(); }

        // Tabs work from anywhere, text fields included.
        switch (e.Key)
        {
            case Key.T when cmd && !shift: Do(() => NewTab(HomeView.Path)); return;
            case Key.W when cmd && !shift: Do(() => CloseTab(_active)); return;
            case Key.Tab when mods.HasFlag(KeyModifiers.Control): Do(() => CycleTab(shift ? -1 : 1)); return;
            case Key.OemCloseBrackets when cmd && shift: Do(() => CycleTab(1)); return;
            case Key.OemOpenBrackets when cmd && shift: Do(() => CycleTab(-1)); return;
            case >= Key.D1 and <= Key.D9 when cmd && !shift:
                int n = e.Key == Key.D9 ? _tabs.Count - 1 : e.Key - Key.D1;
                if (n < _tabs.Count) Do(() => Activate(_tabs[n]));
                return;
            case Key.P when mods == KeyModifiers.Alt || cmd && mods.HasFlag(KeyModifiers.Alt):
                Do(() => _previewToggle.IsChecked = !_preview.IsVisible);
                return;
        }

        // While typing in the address bar, search box or a dialog, keys edit text.
        if (e.Source is TextBox) return;

        switch (e.Key)
        {
            case Key.Enter when mods == KeyModifiers.None: Do(OpenSelection); return;
            case Key.Down when cmd: Do(OpenSelection); return;
            case Key.Up when cmd: Do(Up); return;
            case Key.Up when mods == KeyModifiers.Alt: Do(Up); return;
            case Key.Left when mods == KeyModifiers.Alt: Do(Back); return;
            case Key.Right when mods == KeyModifiers.Alt: Do(Forward); return;
            case Key.OemOpenBrackets when cmd: Do(Back); return;
            case Key.OemCloseBrackets when cmd: Do(Forward); return;
            case Key.Back when cmd: Do(() => Delete(permanent: false)); return;
            case Key.Back when mods == KeyModifiers.None: Do(Back); return;
            case Key.Delete: Do(() => Delete(permanent: shift)); return;
            case Key.F2: Do(Rename); return;
            case Key.F5: Do(() => Load(_path, keepSelection: true)); return;
            case Key.R when cmd: Do(() => Load(_path, keepSelection: true)); return;
            case Key.L when cmd: Do(() => { _address.Focus(); _address.SelectAll(); }); return;
            case Key.F when cmd: Do(() => _search.Focus()); return;
            case Key.N when cmd && shift: Do(NewFolder); return;
            case Key.C when cmd && shift: Do(CopyPath); return;
            case Key.C when cmd: Do(() => CopySelection(cut: false)); return;
            case Key.X when cmd: Do(() => CopySelection(cut: true)); return;
            case Key.V when cmd: Do(Paste); return;
            case Key.I when cmd: Do(ShowProperties); return;
            case Key.OemPeriod when cmd && shift:
                Do(() => _hiddenToggle.IsChecked = !_showHidden);
                return;
        }
    }

    /* =========================================================== status */

    private void UpdateStatus()
    {
        int selected = Selected().Count;
        var text = Formatting.Items(OnHome ? _home.Count : _rows.Count);
        if (selected > 0)
        {
            text += $"    {selected} {(selected == 1 ? "item" : "items")} selected";
            var files = Selected().Where(e => !e.IsDir).ToList();
            if (files.Count == selected) text += $"  {Formatting.Size((ulong)files.Sum(f => (decimal)f.Size))}";
        }
        _status.Text = text;
        _paste.IsEnabled = _clipboard.Paths.Count > 0;
    }

    private void Notice(string message, bool error = false)
    {
        _notice.Text = message;
        _notice.Foreground = error ? new SolidColorBrush(Color.FromRgb(0xc4, 0x2b, 0x1c)) : null;
        if (!error && message.Length > 0)
        {
            DispatcherTimer.RunOnce(() => { if (_notice.Text == message) _notice.Text = ""; }, TimeSpan.FromSeconds(4));
        }
    }

    protected override void OnClosed(EventArgs e)
    {
        _watcher?.Dispose();
        base.OnClosed(e);
    }
}

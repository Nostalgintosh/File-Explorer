using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml.Styling;
using Avalonia.Styling;
using Avalonia.Themes.Fluent;

namespace FileExplorer;

public static class Program
{
    [STAThread]
    public static int Main(string[] args) =>
        BuildAvaloniaApp().StartWithClassicDesktopLifetime(args);

    public static AppBuilder BuildAvaloniaApp() =>
        AppBuilder.Configure<App>()
            .UsePlatformDetect()
            .With(new MacOSPlatformOptions { ShowInDock = true })
            .LogToTrace();
}

/// <summary>Fluent (WinUI-derived) theme, following the system's light/dark setting.</summary>
public sealed class App : Application
{
    public override void Initialize()
    {
        Name = "File Explorer";
        Styles.Add(new FluentTheme());
        Styles.Add(new StyleInclude(new Uri("avares://FileExplorer/"))
        {
            Source = new Uri("avares://Avalonia.Controls.DataGrid/Themes/Fluent.xaml"),
        });
        RequestedThemeVariant = Avalonia.Styling.ThemeVariant.Default;
        // The HTML/CSS version's accent, surfaces and Windows 11 menus.
        Theme.Apply(this);
        // Every window, dialogs included, uses the Electron build's type.
        Styles.Add(new Avalonia.Styling.Style(x => x.Is<Window>())
        {
            Setters =
            {
                new Avalonia.Styling.Setter(TemplatedControl.FontFamilyProperty, Fonts.Ui),
                new Avalonia.Styling.Setter(TemplatedControl.FontSizeProperty, Fonts.Body),
            },
        });
    }

    public override void OnFrameworkInitializationCompleted()
    {
        if (Environment.GetEnvironmentVariable("FE_CHECK_GLYPHS") == "1")
        {
            var failures = Glyphs.CheckAll();
            Console.WriteLine(failures.Count == 0 ? "glyphs: all parse" : string.Join("\n", failures));
            Environment.Exit(failures.Count == 0 ? 0 : 1);
        }
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            // A folder passed on the command line (`open -a "File Explorer" ~/Docs`) opens
            // there; otherwise the window opens on Home, as Explorer does.
            var start = desktop.Args?.FirstOrDefault(a => Directory.Exists(a));
            desktop.MainWindow = new MainWindow(start ?? HomeView.Path);
        }
        base.OnFrameworkInitializationCompleted();
    }
}

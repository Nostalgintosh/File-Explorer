using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml.Styling;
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
    }

    public override void OnFrameworkInitializationCompleted()
    {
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

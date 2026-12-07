using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.Presenters;
using Avalonia.Controls.Primitives;
using Avalonia.Layout;
using Avalonia.Markup.Xaml.MarkupExtensions;
using Avalonia.Media;
using Avalonia.Styling;

namespace FileExplorer;

/// <summary>
/// The Electron build's Fluent tokens (src/renderer/styles/tokens.css) as
/// Avalonia resources, and the Windows 11 menu anatomy from menus.css.
/// Light and dark each get their own values; the accent is Explorer's blue
/// rather than the Mac's, as in the HTML/CSS version.
/// </summary>
public static class Theme
{
    /// <summary>tokens.css --accent-base.</summary>
    public static readonly Color Accent = Color.Parse("#0a5dc2");
    public static readonly Color Danger = Color.Parse("#c42b1c");

    /// <summary>CSS color-mix(in srgb, a p%, b).</summary>
    private static Color Mix(Color a, double p, Color b) => Color.FromRgb(
        (byte)Math.Round(a.R * p + b.R * (1 - p)),
        (byte)Math.Round(a.G * p + b.G * (1 - p)),
        (byte)Math.Round(a.B * p + b.B * (1 - p)));

    public static void Apply(Application app)
    {
        // Fluent derives every accent fill from these seven.
        app.Resources["SystemAccentColor"] = Accent;
        app.Resources["SystemAccentColorLight1"] = Mix(Accent, 0.80, Colors.White);
        app.Resources["SystemAccentColorLight2"] = Mix(Accent, 0.62, Colors.White);   // dark theme's --accent-default
        app.Resources["SystemAccentColorLight3"] = Mix(Accent, 0.45, Colors.White);
        app.Resources["SystemAccentColorDark1"] = Mix(Accent, 0.90, Colors.Black);    // light theme's --accent-secondary
        app.Resources["SystemAccentColorDark2"] = Mix(Accent, 0.80, Colors.Black);
        app.Resources["SystemAccentColorDark3"] = Mix(Accent, 0.70, Colors.Black);

        app.Resources.ThemeDictionaries[ThemeVariant.Light] = Tokens(dark: false);
        app.Resources.ThemeDictionaries[ThemeVariant.Dark] = Tokens(dark: true);
        app.Styles.Add(MenuStyles());
    }

    private static ResourceDictionary Tokens(bool dark)
    {
        SolidColorBrush B(string hex) => new(Color.Parse(hex));
        SolidColorBrush A(byte r, byte g, byte b, double a) => new(Color.FromArgb((byte)Math.Round(a * 255), r, g, b));
        return dark
            ? new ResourceDictionary
            {
                ["FeChrome"] = B("#202020"),            // --mica-base
                ["FeContent"] = B("#1c1c1c"),           // --mica-alt
                ["FeControl"] = B("#2e2e2e"),           // address and search boxes
                ["FeFlyout"] = B("#2c2c2c"),            // --acrylic-fallback
                ["FeCard"] = A(255, 255, 255, 0.0512),  // --card-default
                ["FeSubtle"] = A(255, 255, 255, 0.0605),  // --subtle-secondary
                ["FeSubtlePressed"] = A(255, 255, 255, 0.0419),
                ["FeStrokeSurface"] = A(117, 117, 117, 0.4),
                ["FeDivider"] = A(255, 255, 255, 0.0837),
                ["FeTextSecondary"] = A(255, 255, 255, 0.786),
                ["FeAccent"] = new SolidColorBrush(Mix(Accent, 0.62, Colors.White)),
                ["FeAccentSubtle"] = new SolidColorBrush(Color.FromArgb(56, Accent.R, Accent.G, Accent.B)),
                ["FeOnAccent"] = B("#000000"),
            }
            : new ResourceDictionary
            {
                ["FeChrome"] = B("#f3f3f3"),
                ["FeContent"] = B("#ffffff"),
                ["FeControl"] = B("#ffffff"),
                ["FeFlyout"] = B("#f9f9f9"),
                ["FeCard"] = A(255, 255, 255, 0.7),
                ["FeSubtle"] = A(0, 0, 0, 0.0373),
                ["FeSubtlePressed"] = A(0, 0, 0, 0.0241),
                ["FeStrokeSurface"] = A(117, 117, 117, 0.4),
                ["FeDivider"] = A(0, 0, 0, 0.0803),
                ["FeTextSecondary"] = A(0, 0, 0, 0.6063),
                ["FeAccent"] = new SolidColorBrush(Accent),
                ["FeAccentSubtle"] = new SolidColorBrush(Color.FromArgb(31, Accent.R, Accent.G, Accent.B)),
                ["FeOnAccent"] = B("#ffffff"),
            };
    }

    private static DynamicResourceExtension Res(string key) => new(key);

    /// <summary>
    /// menus.css: 8px radius, 1px hairline, 4px padding, 32px rows with 4px
    /// corners, a subtle hover, and red for destructive commands.
    /// </summary>
    private static Styles MenuStyles() =>
    [
        // Command-bar buttons stay flat when dimmed, as in the HTML/CSS version.
        new Style(x => x.OfType<Button>().Class("flat").Class(":disabled").Template().OfType<ContentPresenter>())
        {
            Setters = { new Setter(ContentPresenter.BackgroundProperty, Brushes.Transparent) },
        },
        new Style(x => x.OfType<Button>().Class("flat").Class(":disabled"))
        {
            Setters = { new Setter(Visual.OpacityProperty, 0.45) },
        },
        new Style(x => x.OfType<ContextMenu>())
        {
            Setters =
            {
                new Setter(TemplatedControl.BackgroundProperty, Res("FeFlyout")),
                new Setter(TemplatedControl.BorderBrushProperty, Res("FeStrokeSurface")),
                new Setter(TemplatedControl.BorderThicknessProperty, new Thickness(1)),
                new Setter(TemplatedControl.CornerRadiusProperty, new CornerRadius(8)),
                new Setter(TemplatedControl.PaddingProperty, new Thickness(4)),
                new Setter(Layoutable.MinWidthProperty, 200.0),
                new Setter(Layoutable.MaxWidthProperty, 380.0),
            },
        },
        // Submenus are MenuFlyoutPresenter-free popups of the MenuItem: same look.
        new Style(x => x.OfType<MenuItem>().Template().OfType<Popup>().Child().OfType<Border>())
        {
            Setters =
            {
                new Setter(Border.BackgroundProperty, Res("FeFlyout")),
                new Setter(Border.BorderBrushProperty, Res("FeStrokeSurface")),
                new Setter(Border.BorderThicknessProperty, new Thickness(1)),
                new Setter(Border.CornerRadiusProperty, new CornerRadius(8)),
                new Setter(Decorator.PaddingProperty, new Thickness(4)),
            },
        },
        new Style(x => x.OfType<MenuItem>())
        {
            Setters =
            {
                new Setter(Layoutable.HeightProperty, 32.0),
                new Setter(TemplatedControl.PaddingProperty, new Thickness(10, 0, 8, 0)),
                new Setter(TemplatedControl.CornerRadiusProperty, new CornerRadius(4)),
                new Setter(TemplatedControl.FontSizeProperty, Fonts.Body),
            },
        },
        new Style(x => x.OfType<MenuItem>().Class(":pointerover").Template().Name("PART_LayoutRoot"))
        {
            Setters = { new Setter(Border.BackgroundProperty, Res("FeSubtle")) },
        },
        new Style(x => x.OfType<MenuItem>().Class(":selected").Template().Name("PART_LayoutRoot"))
        {
            Setters = { new Setter(Border.BackgroundProperty, Res("FeSubtle")) },
        },
        new Style(x => x.OfType<MenuItem>().Class(":pressed").Template().Name("PART_LayoutRoot"))
        {
            Setters = { new Setter(Border.BackgroundProperty, Res("FeSubtlePressed")) },
        },
        new Style(x => x.OfType<MenuItem>().Class("danger").Class(":pointerover"))
        {
            Setters = { new Setter(TemplatedControl.ForegroundProperty, new SolidColorBrush(Danger)) },
        },
        new Style(x => x.OfType<MenuItem>().Class("danger").Class(":pointerover").Template().Name("PART_LayoutRoot"))
        {
            Setters = { new Setter(Border.BackgroundProperty, new SolidColorBrush(Color.FromArgb(31, Danger.R, Danger.G, Danger.B))) },
        },
        // The icon strip is a row of buttons, not a command: no hover of its own.
        new Style(x => x.OfType<MenuItem>().Class("iconbar"))
        {
            Setters =
            {
                new Setter(Layoutable.HeightProperty, 40.0),
                new Setter(TemplatedControl.PaddingProperty, new Thickness(0)),
            },
        },
        new Style(x => x.OfType<MenuItem>().Class("iconbar").Class(":pointerover").Template().Name("PART_LayoutRoot"))
        {
            Setters = { new Setter(Border.BackgroundProperty, Brushes.Transparent) },
        },
        new Style(x => x.OfType<MenuItem>().Class("iconbar").Class(":selected").Template().Name("PART_LayoutRoot"))
        {
            Setters = { new Setter(Border.BackgroundProperty, Brushes.Transparent) },
        },
        new Style(x => x.OfType<Button>().Class("strip"))
        {
            Setters =
            {
                new Setter(TemplatedControl.BackgroundProperty, Brushes.Transparent),
                new Setter(TemplatedControl.BorderThicknessProperty, new Thickness(0)),
                new Setter(TemplatedControl.CornerRadiusProperty, new CornerRadius(4)),
                new Setter(Layoutable.HeightProperty, 34.0),
                new Setter(Layoutable.HorizontalAlignmentProperty, Avalonia.Layout.HorizontalAlignment.Stretch),
                new Setter(ContentControl.HorizontalContentAlignmentProperty, Avalonia.Layout.HorizontalAlignment.Center),
                new Setter(ContentControl.VerticalContentAlignmentProperty, Avalonia.Layout.VerticalAlignment.Center),
            },
        },
        new Style(x => x.OfType<Button>().Class("strip").Class(":pointerover").Template().OfType<ContentPresenter>())
        {
            Setters = { new Setter(ContentPresenter.BackgroundProperty, Res("FeSubtle")) },
        },
        new Style(x => x.OfType<Button>().Class("strip").Class("danger").Class(":pointerover").Template().OfType<ContentPresenter>())
        {
            Setters = { new Setter(ContentPresenter.ForegroundProperty, new SolidColorBrush(Danger)) },
        },
        new Style(x => x.OfType<Separator>().Class("menu"))
        {
            Setters =
            {
                new Setter(Layoutable.MarginProperty, new Thickness(8, 4)),
                new Setter(TemplatedControl.BackgroundProperty, Res("FeDivider")),
                new Setter(Layoutable.HeightProperty, 1.0),
            },
        },
    ];
}

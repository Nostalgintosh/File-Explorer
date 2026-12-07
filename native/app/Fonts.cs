using Avalonia.Media;

namespace FileExplorer;

/// <summary>
/// The Electron build's type (src/renderer/styles/tokens.css): Segoe UI Variable
/// where it's installed, then the closest faces, then the system font; Cascadia
/// for code. Sizes follow the WinUI ramp it uses.
/// </summary>
public static class Fonts
{
    public static readonly FontFamily Ui = new("Segoe UI Variable Text, Segoe UI Variable, Segoe UI, Selawik, Inter, $Default");
    public static readonly FontFamily Display = new("Segoe UI Variable Display, Segoe UI Variable, Segoe UI, Selawik, Inter, $Default");
    public static readonly FontFamily Mono = new("Cascadia Code, Cascadia Mono, SF Mono, Menlo, Consolas");

    public const double Caption = 12;
    public const double Body = 14;     // Explorer's list text
    public const double Subtitle = 20;
}

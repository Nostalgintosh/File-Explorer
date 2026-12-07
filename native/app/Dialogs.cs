using Avalonia;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;
using FileExplorer.Native;

namespace FileExplorer;

/// <summary>WinUI-style content dialogs: a body, then a band of buttons.</summary>
public static class Dialogs
{
    private static Window Shell(string title, Control body, StackPanel buttons, double width = 420)
    {
        var footer = new Border
        {
            Padding = new Thickness(24, 18),
            Child = buttons,
        };
        footer.Bind(Border.BackgroundProperty, footer.GetResourceObservable("SystemControlBackgroundChromeMediumLowBrush"));
        var content = new DockPanel();
        DockPanel.SetDock(footer, Dock.Bottom);
        content.Children.Add(footer);
        content.Children.Add(new StackPanel
        {
            Margin = new Thickness(24, 22, 24, 20),
            Spacing = 12,
            Children =
            {
                new TextBlock { Text = title, FontSize = 20, FontWeight = FontWeight.SemiBold, TextWrapping = TextWrapping.Wrap },
                body,
            },
        });
        return new Window
        {
            Title = title,
            Width = width,
            SizeToContent = SizeToContent.Height,
            CanResize = false,
            ShowInTaskbar = false,
            WindowStartupLocation = WindowStartupLocation.CenterOwner,
            Content = content,
        };
    }

    private static StackPanel ButtonRow() => new()
    {
        Orientation = Orientation.Horizontal,
        HorizontalAlignment = HorizontalAlignment.Right,
        Spacing = 8,
    };

    private static Button Primary(string text) => new()
    {
        Content = text,
        MinWidth = 110,
        IsDefault = true,
        Classes = { "accent" },
        HorizontalContentAlignment = HorizontalAlignment.Center,
    };

    private static Button Secondary(string text) => new()
    {
        Content = text,
        MinWidth = 110,
        IsCancel = true,
        HorizontalContentAlignment = HorizontalAlignment.Center,
    };

    /// <summary>
    /// One-line prompt. With <paramref name="selectStem"/>, only the part before
    /// the extension is selected, as Explorer does on rename.
    /// </summary>
    public static async Task<string?> Prompt(Window owner, string title, string message, string value, bool selectStem)
    {
        var input = new TextBox { Text = value };
        var body = new StackPanel { Spacing = 10 };
        if (message.Length > 0) body.Children.Add(new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap, Opacity = 0.8 });
        body.Children.Add(input);

        var ok = Primary("OK");
        var cancel = Secondary("Cancel");
        var row = ButtonRow();
        row.Children.Add(ok);
        row.Children.Add(cancel);
        var dialog = Shell(title, body, row);

        string? result = null;
        ok.Click += (_, _) => { result = input.Text; dialog.Close(); };
        cancel.Click += (_, _) => dialog.Close();
        dialog.Opened += (_, _) =>
        {
            input.Focus();
            int dot = value.LastIndexOf('.');
            input.SelectionStart = 0;
            input.SelectionEnd = selectStem && dot > 0 ? dot : value.Length;
        };
        await dialog.ShowDialog(owner);
        return string.IsNullOrWhiteSpace(result) ? null : result.Trim();
    }

    public static async Task<bool> Confirm(Window owner, string title, string message, string confirm, string cancelText = "Cancel")
    {
        var yes = Primary(confirm);
        var no = Secondary(cancelText);
        var row = ButtonRow();
        row.Children.Add(yes);
        row.Children.Add(no);
        var dialog = Shell(title, new TextBlock { Text = message, TextWrapping = TextWrapping.Wrap }, row);
        bool result = false;
        yes.Click += (_, _) => { result = true; dialog.Close(); };
        no.Click += (_, _) => dialog.Close();
        await dialog.ShowDialog(owner);
        return result;
    }

    public static Task Info(Window owner, string title, string text, double width = 420)
    {
        var ok = Primary("OK");
        ok.IsCancel = true;
        var row = ButtonRow();
        row.Children.Add(ok);
        var body = new SelectableTextBlock { Text = text, TextWrapping = TextWrapping.Wrap };
        var dialog = Shell(title, body, row, width);
        ok.Click += (_, _) => dialog.Close();
        return dialog.ShowDialog(owner);
    }

    /// <summary>
    /// Properties for one item. A folder's size counts up live and stops when
    /// the dialog closes, as the Electron version does.
    /// </summary>
    public static async Task Properties(Window owner, Entry entry)
    {
        string Lines(string size) => string.Join('\n',
            $"Type:  {Formatting.Kind(entry)}",
            $"Location:  {Path.GetDirectoryName(entry.Path)}",
            $"Size:  {size}",
            $"Created:  {Formatting.Date(entry.Birthtime)}",
            $"Modified:  {Formatting.Date(entry.Mtime)}",
            $"Accessed:  {Formatting.Date(entry.Atime)}");

        var text = new SelectableTextBlock
        {
            Text = Lines(entry.IsDir ? "Calculating…" : $"{Formatting.Size(entry.Size)} ({Formatting.Bytes(entry.Size)})"),
            LineHeight = 22,
        };
        var ok = Primary("OK");
        ok.IsCancel = true;
        var row = ButtonRow();
        row.Children.Add(ok);
        var dialog = Shell(entry.Name, text, row);
        ok.Click += (_, _) => dialog.Close();

        using var job = new Core.Job();
        if (entry.IsDir)
        {
            _ = Core.FolderSizeAsync(entry.Path, job).ContinueWith(t =>
            {
                if (t.Result is not { Ok: true } r || r.Cancelled) return;
                var extra = r.Truncated ? "  (partial)" : "";
                Avalonia.Threading.Dispatcher.UIThread.Post(() => text.Text = Lines(
                    $"{Formatting.Size(r.Bytes)} ({Formatting.Bytes(r.Bytes)}), {Formatting.Items((int)r.Files)}, {r.Folders:N0} folders{extra}"));
            });
        }
        await dialog.ShowDialog(owner);
        job.Cancel();
    }

    /// <summary>Copy/move progress card with a working Cancel.</summary>
    public sealed class TransferCard
    {
        private readonly Window _window;
        private readonly ProgressBar _bar = new() { Minimum = 0, Maximum = 100, IsIndeterminate = true, Height = 4 };
        private readonly TextBlock _name = new() { Text = "Preparing…", TextTrimming = TextTrimming.CharacterEllipsis };
        private readonly TextBlock _count = new() { Opacity = 0.7 };

        public TransferCard(Window owner, string title, Action onCancel)
        {
            var cancel = Secondary("Cancel");
            cancel.Click += (_, _) => { _name.Text = "Cancelling…"; onCancel(); };
            var row = ButtonRow();
            row.Children.Add(cancel);
            var body = new StackPanel { Spacing = 10, Children = { _bar, _name, _count } };
            _window = Shell(title, body, row, 440);
            _window.Show(owner);
        }

        public void Update(TransferProgress p)
        {
            if (p.Total > 0)
            {
                _bar.IsIndeterminate = false;
                _bar.Value = Math.Min(100, p.Done * 100.0 / p.Total);
            }
            if (p.Name.Length > 0) _name.Text = p.Name;
            _count.Text = p.Count > 0 ? $"{Math.Min(p.Index + 1, p.Count)} of {p.Count}" : "";
        }

        public void Close() => _window.Close();
    }
}

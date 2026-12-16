using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using BlackBox.Core;
using Microsoft.Win32;

namespace BlackBox.App.Navigation;

public partial class RecordingOpenPanel : UserControl
{
    private static readonly string SamplesDirectory = Path.Combine(AppContext.BaseDirectory, "samples");
    private const string FiberEventPrefix = "光纤误码 ";
    private readonly IRecordingReader _reader;
    private readonly IRecordingReader? _zipReader;
    private readonly IWaveformNavigator? _navigator;
    private EventRow[] _events = [];

    public RecordingOpenPanel(IRecordingReader reader, IRecordingReader? zipReader = null, IWaveformNavigator? navigator = null)
    {
        _reader = reader;
        _zipReader = zipReader;
        _navigator = navigator;
        InitializeComponent();
    }

    public event Action<BlackBoxRecording>? RecordingOpened;

    private async void OpenSample_Click(object sender, RoutedEventArgs e)
    {
        await LoadRecordingAsync(Path.Combine(SamplesDirectory, "fault-with-clock.mock.json"));
    }

    private async void OpenFile_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new OpenFileDialog
        {
            Title = "打开黑匣子记录",
            Filter = _zipReader is null
                ? "黑匣子模拟记录 (*.mock.json)|*.mock.json|JSON 文件 (*.json)|*.json"
                : "黑匣子记录 (*.zip;*.json)|*.zip;*.json|现场导出 (*.zip)|*.zip|模拟记录 (*.json)|*.json",
            CheckFileExists = true
        };

        if (dialog.ShowDialog(Window.GetWindow(this)) == true)
        {
            await LoadRecordingAsync(dialog.FileName);
        }
    }

    private async Task LoadRecordingAsync(string path)
    {
        OpenSampleButton.IsEnabled = false;
        OpenFileButton.IsEnabled = false;
        var fileName = Path.GetFileName(path);
        StatusText.Text = $"正在读取 {fileName}…";

        try
        {
            var reader = _zipReader is not null && Path.GetExtension(path).Equals(".zip", StringComparison.OrdinalIgnoreCase)
                ? _zipReader
                : _reader;
            var result = await reader.ReadAsync(path);
            var details = string.Join(Environment.NewLine,
                result.Diagnostics.Select(item => item.Source is { } diagnosticSource && diagnosticSource != path
                    ? $"[{item.Code}] {item.Message}（{diagnosticSource}）"
                    : $"[{item.Code}] {item.Message}"));

            if (result.Recording is not { } recording)
            {
                StatusText.Text = $"打开失败 · {fileName}\n{details}";
                return;
            }

            RecordingTitle.Text = recording.Title;
            RecordingInfo.Text = $"{FormatCoverage(recording.Timeline)}\n" +
                                 $"{recording.Channels.Length} 个通道 · {recording.Events.Length} 个事件";
            var source = recording.IsSimulated ? "模拟记录" : "现场记录";
            StatusText.Text = details.Length == 0
                ? $"{source} · {fileName}"
                : $"{source} · {fileName}\n{details}";

            RecordingOpened?.Invoke(recording);
            _events = recording.Events.Select(item => new EventRow(FormatEventTime(item, recording.Timeline), item.Name, item.Offset)).ToArray();
            FiberOnlyCheckBox.IsChecked = recording.Channels.Any(item => item.Id.StartsWith("fiberinfo/", StringComparison.Ordinal));
            RefreshEvents();
            EventPanel.Visibility = Visibility.Visible;
        }
        finally
        {
            OpenSampleButton.IsEnabled = true;
            OpenFileButton.IsEnabled = true;
        }
    }

    private void FilterEvents_Click(object sender, RoutedEventArgs e) => RefreshEvents();

    private void RefreshEvents()
    {
        var fiberOnly = FiberOnlyCheckBox.IsChecked == true;
        var rows = fiberOnly ? _events.Where(item => item.Name.StartsWith(FiberEventPrefix, StringComparison.Ordinal)).ToArray() : _events;
        EventGrid.ItemsSource = rows;
        EventCountText.Text = $"{(fiberOnly ? "光纤误码" : "记录事件")} · {rows.Length:N0} 条";
    }

    private void EventGrid_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (EventGrid.SelectedItem is EventRow item)
        {
            _navigator?.GoTo(item.Offset);
        }
    }

    private static string FormatEventTime(RecordingEvent item, RecordingTimeline timeline)
    {
        const string deviceTimePrefix = "设备记录时间 ";
        if (item.Description is { } description && description.StartsWith(deviceTimePrefix, StringComparison.Ordinal))
        {
            var end = description.IndexOf('\n');
            return description[deviceTimePrefix.Length..(end < 0 ? description.Length : end)];
        }

        return timeline.AbsoluteOrigin is { } origin
            ? (origin + item.Offset).ToString("yyyy-MM-dd HH:mm:ss.fff zzz", CultureInfo.InvariantCulture)
            : item.Offset.ToString("c", CultureInfo.InvariantCulture);
    }

    private static string FormatCoverage(RecordingTimeline timeline)
    {
        var relative = $"相对于{timeline.OffsetOriginLabel} {timeline.StartOffset:c} 至 {timeline.EndOffset:c}";
        if (timeline.AbsoluteOrigin is not DateTimeOffset origin)
        {
            return $"覆盖时段 · {relative}";
        }

        const string timeFormat = "yyyy-MM-dd HH:mm:ss.fffffff zzz";
        var start = (origin + timeline.StartOffset).ToString(timeFormat, CultureInfo.InvariantCulture);
        var end = (origin + timeline.EndOffset).ToString(timeFormat, CultureInfo.InvariantCulture);
        return $"记录时钟 · {start} 至 {end}\n覆盖时段 · {relative}";
    }

    private sealed record EventRow(string Time, string Name, TimeSpan Offset);
}

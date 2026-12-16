using System.Windows.Controls;
using BlackBox.Core;

namespace BlackBox.App.Waveforms;

public partial class WaveformView : UserControl, IWaveformNavigator
{
    public WaveformView()
    {
        InitializeComponent();
    }

    public void SetRecording(BlackBoxRecording recording)
    {
        ChannelGrid.ItemsSource = recording.Channels.Select(channel => new
        {
            channel.Id,
            channel.Name,
            channel.Unit,
            SampleCount = channel.Segments.Sum(segment => segment.Samples.Length),
            SegmentCount = channel.Segments.Length
        }).ToArray();

        GoTo(recording.Timeline.StartOffset);
    }

    public void GoTo(TimeSpan offset)
    {
        TargetTimeText.Text = $"定位目标 · {offset:c}";
    }
}

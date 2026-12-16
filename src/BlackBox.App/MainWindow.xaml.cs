using System.Windows;
using BlackBox.App.Navigation;
using BlackBox.Readers.Simulation;
using BlackBox.Readers.Vendor;

namespace BlackBox.App;

public partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();

        var recordingPanel = new RecordingOpenPanel(new SimulatedRecordingReader(), new HmiZipRecordingReader(), Waveform);
        recordingPanel.RecordingOpened += Waveform.SetRecording;
        RecordingOpenHost.Content = recordingPanel;
    }
}

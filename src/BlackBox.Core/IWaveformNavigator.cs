namespace BlackBox.Core;

public interface IWaveformNavigator
{
    // Offset uses the currently loaded recording's time origin.
    void GoTo(TimeSpan offset);
}

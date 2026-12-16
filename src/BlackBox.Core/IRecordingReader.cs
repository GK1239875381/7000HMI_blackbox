using System.Collections.Immutable;

namespace BlackBox.Core;

public interface IRecordingReader
{
    Task<RecordingReadResult> ReadAsync(string path, CancellationToken cancellationToken = default);
}

public sealed record RecordingReadResult(
    BlackBoxRecording? Recording,
    ImmutableArray<RecordingDiagnostic> Diagnostics);

public sealed record RecordingDiagnostic(
    DiagnosticSeverity Severity,
    string Code,
    string Message,
    string? Source = null);

public enum DiagnosticSeverity
{
    Info,
    Warning,
    Error
}

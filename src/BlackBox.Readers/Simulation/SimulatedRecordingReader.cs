using System.Text.Json;
using BlackBox.Core;

namespace BlackBox.Readers.Simulation;

public sealed class SimulatedRecordingReader : IRecordingReader
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        RespectRequiredConstructorParameters = true
    };

    public async Task<RecordingReadResult> ReadAsync(
        string path, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();

        SimulatedFile? file;
        try
        {
            await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read,
                bufferSize: 16 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
            file = await JsonSerializer.DeserializeAsync<SimulatedFile>(stream, JsonOptions, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (JsonException ex)
        {
            var location = ex.LineNumber is long line ? $"（第 {line + 1} 行）" : string.Empty;
            return Failed("SIM_JSON", $"模拟记录的 JSON 无法解析{location}。", path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException
                                   or NotSupportedException)
        {
            return Failed("SIM_IO", $"无法读取模拟记录。{ex.Message}", path);
        }

        if (file is null)
        {
            return Failed("SIM_DATA", "模拟记录为空。", path);
        }

        if (file.FormatVersion != 1)
        {
            return Failed("SIM_VERSION", $"模拟记录版本 {file.FormatVersion} 不受支持。", path);
        }

        if (file.Recording is not { IsSimulated: true } recording)
        {
            return Failed("SIM_DATA", "文件须包含明确标记为模拟数据的记录。", path);
        }

        if (recording.Events.IsDefault)
        {
            recording = recording with { Events = [] };
        }

        var validationError = Validate(recording, cancellationToken);
        return validationError is null
            ? new RecordingReadResult(recording, [])
            : Failed("SIM_DATA", validationError, path);
    }

    private static string? Validate(BlackBoxRecording recording, CancellationToken cancellationToken)
    {
        if (recording.Timeline is not { } timeline || timeline.StartOffset > timeline.EndOffset ||
            string.IsNullOrWhiteSpace(timeline.OffsetOriginLabel))
        {
            return "模拟记录的时间覆盖范围或时间参照无效。";
        }

        if (timeline.AbsoluteOrigin is DateTimeOffset origin)
        {
            try
            {
                _ = origin + timeline.StartOffset;
                _ = origin + timeline.EndOffset;
            }
            catch (ArgumentOutOfRangeException)
            {
                return "模拟记录的覆盖范围超出可表示的日期。";
            }
        }

        if (string.IsNullOrWhiteSpace(recording.Title) || recording.Channels.IsDefaultOrEmpty)
        {
            return "模拟记录须包含标题和通道。";
        }

        var channelIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var channel in recording.Channels)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (channel is null || string.IsNullOrWhiteSpace(channel.Id) ||
                !channelIds.Add(channel.Id) || string.IsNullOrWhiteSpace(channel.Name) ||
                channel.Unit is null || channel.Segments.IsDefault)
            {
                return "模拟记录的通道定义缺失或通道 ID 重复。";
            }

            if (!HasValidSamples(channel, timeline))
            {
                return $"通道 {channel.Id} 的采样段为空、时间无序、样点超出范围或数值非有限。";
            }
        }

        TimeSpan? previousEvent = null;
        foreach (var item in recording.Events)
        {
            if (item is null || string.IsNullOrWhiteSpace(item.Name) ||
                item.Offset < timeline.StartOffset || item.Offset > timeline.EndOffset ||
                item.Offset < previousEvent)
            {
                return "模拟记录的事件定义无效、时间无序或超出覆盖范围。";
            }

            previousEvent = item.Offset;
        }

        return null;
    }

    private static bool HasValidSamples(RecordingChannel channel, RecordingTimeline timeline)
    {
        TimeSpan? previousSample = null;
        foreach (var segment in channel.Segments)
        {
            if (segment is null || segment.Samples.IsDefaultOrEmpty)
            {
                return false;
            }

            foreach (var sample in segment.Samples)
            {
                if (sample.Offset <= previousSample || sample.Offset < timeline.StartOffset ||
                    sample.Offset > timeline.EndOffset || !double.IsFinite(sample.Value))
                {
                    return false;
                }

                previousSample = sample.Offset;
            }
        }

        return true;
    }

    private static RecordingReadResult Failed(string code, string message, string path) =>
        new(null, [new RecordingDiagnostic(DiagnosticSeverity.Error, code, message, path)]);

    private sealed record SimulatedFile(int FormatVersion, BlackBoxRecording? Recording);
}

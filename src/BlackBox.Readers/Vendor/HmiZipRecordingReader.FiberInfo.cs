using System.Collections.Immutable;
using BlackBox.Core;

namespace BlackBox.Readers.Vendor;

public sealed partial class HmiZipRecordingReader
{
    private const int FiberUnitsPerGroup = 3;
    private const int FiberChannelCount = 10 * FiberUnitsPerGroup;
    private static readonly string[] FiberUnitNames = Enumerable.Range(0, FiberChannelCount)
        .Select(index => FormattableString.Invariant($"{(char)('A' + index % FiberUnitsPerGroup)}{index / FiberUnitsPerGroup + 1}"))
        .ToArray();

    private static DeviceRow? TryReadFiberRow(
        string[] fields, DateOnly date, string source, int lineNumber, bool startsSegment)
    {
        var firstValue = 1;
        if (!TryParseDeviceTime(fields[0], out var time))
        {
            if (fields.Length < 2 || !TryParseDeviceTime($"{fields[0]} {fields[1]}", out time))
            {
                return null;
            }

            firstValue = 2;
        }

        var valueCount = fields.Length - firstValue;
        if (valueCount % FiberUnitsPerGroup == 1 && fields[^1].Length == 0)
        {
            valueCount--;
        }

        if (DateOnly.FromDateTime(time) != date || valueCount is < FiberUnitsPerGroup or > FiberChannelCount ||
            valueCount % FiberUnitsPerGroup != 0)
        {
            return null;
        }

        var states = new bool?[FiberChannelCount];
        var hasValue = false;
        var hasInvalidValue = false;
        for (var channel = 0; channel < valueCount; channel++)
        {
            var field = fields[firstValue + channel];
            if (field.Length == 0)
            {
                continue;
            }

            if (ReadErrorState(field) is bool hasError)
            {
                states[channel] = hasError;
                hasValue = true;
            }
            else
            {
                hasInvalidValue = true;
            }
        }

        if (!hasValue)
        {
            return null;
        }

        return new(time, null, null, new(states, startsSegment, hasInvalidValue, source, lineNumber));
    }

    private static bool? ReadErrorState(ReadOnlySpan<char> field)
    {
        if (field[0] is '+' or '-')
        {
            field = field[1..];
        }

        return field.IsEmpty || field.IndexOfAnyExceptInRange('0', '9') >= 0 ? null : field.ContainsAnyExcept('0');
    }

    private static (ImmutableArray<RecordingChannel> Channels, ImmutableArray<RecordingEvent> Events) BuildFiberData(
        DeviceRow[] orderedRows, DateTime origin, ImmutableArray<RecordingDiagnostic>.Builder diagnostics,
        CancellationToken cancellationToken)
    {
        var frames = new List<(DateTime Time, bool?[] States, bool StartsSegment)>();
        var events = ImmutableArray.CreateBuilder<RecordingEvent>();
        foreach (var sameTime in orderedRows.Where(item => item.Fiber is not null).GroupBy(item => item.Time))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var first = sameTime.First().Fiber!;
            var startsSegment = first.StartsSegment;
            foreach (var duplicate in sameTime.Skip(1))
            {
                var row = duplicate.Fiber!;
                diagnostics.Add(new(DiagnosticSeverity.Warning, "HMI_FIBER_DUPLICATE",
                    $"第 {row.LineNumber} 行的光纤记录时间重复，各单元的误码状态已合并。", row.Source));
                for (var channel = 0; channel < FiberChannelCount; channel++)
                {
                    if (first.States[channel] is not true && row.States[channel] is bool state)
                    {
                        first.States[channel] = state;
                    }
                }

                startsSegment |= row.StartsSegment;
            }

            frames.Add((sameTime.Key, first.States, startsSegment));
            var affectedUnits = new List<string>();
            for (var channel = 0; channel < FiberChannelCount; channel++)
            {
                if (first.States[channel] is true)
                {
                    affectedUnits.Add(FiberUnitNames[channel]);
                }
            }

            if (affectedUnits.Count > 0)
            {
                var sources = string.Join('\n', sameTime.Select(item => $"{item.Fiber!.Source} 第 {item.Fiber.LineNumber} 行"));
                events.Add(new(sameTime.Key - origin, $"光纤误码 {string.Join('、', affectedUnits)}",
                    $"设备记录时间 {FormatDeviceTime(sameTime.Key)}\n{sources}"));
            }
        }

        if (frames.Count == 0)
        {
            return ([], []);
        }

        var channels = ImmutableArray.CreateBuilder<RecordingChannel>();
        for (var channel = 0; channel < FiberChannelCount; channel++)
        {
            var segments = ImmutableArray.CreateBuilder<SampleSegment>();
            var samples = ImmutableArray.CreateBuilder<RecordingSample>();
            DateTime? previousDate = null;
            foreach (var frame in frames)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var state = frame.States[channel];
                if (samples.Count > 0 && (previousDate != frame.Time.Date || frame.StartsSegment || state is null))
                {
                    segments.Add(new(samples.ToImmutable()));
                    samples.Clear();
                }

                if (state is bool hasError)
                {
                    samples.Add(new(frame.Time - origin, hasError ? 1 : 0));
                }

                previousDate = frame.Time.Date;
            }

            if (samples.Count > 0)
            {
                segments.Add(new(samples.ToImmutable()));
            }

            if (segments.Count > 0)
            {
                var name = FiberUnitNames[channel];
                channels.Add(new($"fiberinfo/{name}", $"{name} 光纤误码", string.Empty, segments.ToImmutable()));
            }
        }

        return (channels.ToImmutable(), events.ToImmutable());
    }

    private sealed record FiberRow(bool?[] States, bool StartsSegment, bool HasInvalidValue, string Source, int LineNumber);
}

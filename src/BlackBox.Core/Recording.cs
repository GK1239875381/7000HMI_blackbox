using System.Collections.Immutable;
using System.Text.Json.Serialization;

namespace BlackBox.Core;

public sealed record BlackBoxRecording(
    string Title,
    bool IsSimulated,
    RecordingTimeline Timeline,
    ImmutableArray<RecordingChannel> Channels,
    ImmutableArray<RecordingEvent> Events);

public sealed record RecordingTimeline(
    TimeSpan StartOffset,
    TimeSpan EndOffset,
    string OffsetOriginLabel,
    DateTimeOffset? AbsoluteOrigin = null);

public sealed record RecordingChannel(
    string Id,
    string Name,
    string Unit,
    ImmutableArray<SampleSegment> Segments);

// Separate segments at every known gap so callers can render it as empty space.
public sealed record SampleSegment(ImmutableArray<RecordingSample> Samples);

[method: JsonConstructor]
public readonly record struct RecordingSample(TimeSpan Offset, double Value);

public sealed record RecordingEvent(TimeSpan Offset, string Name, string? Description = null);

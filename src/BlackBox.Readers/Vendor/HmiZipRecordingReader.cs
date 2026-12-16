using System.Collections.Immutable;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using BlackBox.Core;

namespace BlackBox.Readers.Vendor;

public sealed partial class HmiZipRecordingReader : IRecordingReader
{
    private static readonly Encoding LegacyZipNames = CodePagesEncodingProvider.Instance.GetEncoding(54936)!;
    private static readonly Encoding CsvEncoding = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
    private static readonly uint[] CrcTable = CreateCrcTable();

    public async Task<RecordingReadResult> ReadAsync(string path, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();

        try
        {
            await using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read,
                bufferSize: 16 * 1024, FileOptions.Asynchronous);
            await using var archive = await ZipArchive.CreateAsync(input, ZipArchiveMode.Read, leaveOpen: true,
                entryNameEncoding: LegacyZipNames, cancellationToken).ConfigureAwait(false);
            return await ReadArchiveAsync(archive, path, cancellationToken).ConfigureAwait(false);
        }
        catch (InvalidDataException)
        {
            return Failed("HMI_ZIP", "无法读取 ZIP 目录，压缩包可能损坏或被截断。", path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return Failed("HMI_IO", $"无法打开导出文件。{ex.Message}", path);
        }
    }

    private static async Task<RecordingReadResult> ReadArchiveAsync(
        ZipArchive archive, string path, CancellationToken cancellationToken)
    {
        var members = new List<ExportMember>();
        foreach (var entry in archive.Entries)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (IdentifyMember(entry) is { } member)
            {
                members.Add(member);
            }
        }

        if (members.Count == 0)
        {
            return Failed("HMI_FORMAT", "ZIP 中没有识别到 HMI 导出文件。", path);
        }

        if (members.Any(member => member.Root != members[0].Root))
        {
            return Failed("HMI_ROOT", "ZIP 中包含多个导出目录，无法将它们合并为同一设备记录。", path);
        }

        var rows = new List<DeviceRow>();
        var diagnostics = ImmutableArray.CreateBuilder<RecordingDiagnostic>();
        foreach (var member in members.Where(member => member.Group != "bboxinfo"))
        {
            await ReadCsvAsync(member, rows, diagnostics, cancellationToken).ConfigureAwait(false);
        }

        var waveformFiles = members.Where(member => member.Group == "bboxinfo").ToArray();
        if (waveformFiles.Length == 0)
        {
            diagnostics.Add(new(DiagnosticSeverity.Info, "HMI_NO_BBOX", "本次导出没有 bboxinfo。", path));
        }
        else
        {
            var severity = rows.Count == 0 ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning;
            foreach (var member in waveformFiles)
            {
                diagnostics.Add(new(severity, "HMI_BBOX_FORMAT", "此 bboxinfo 的波形字段定义尚未确认。", member.Entry.FullName));
            }
        }

        cancellationToken.ThrowIfCancellationRequested();
        if (rows.Count == 0)
        {
            diagnostics.Add(new(DiagnosticSeverity.Error, "HMI_NO_DATA", "导出中没有可读取的记录。", path));
            return new(null, diagnostics.ToImmutable());
        }

        var ordered = rows.OrderBy(item => item.Time).ToArray();
        var origin = ordered[0].Time;
        var (channels, opticalEvents) = BuildFiberData(ordered, origin, diagnostics, cancellationToken);
        var events = new List<RecordingEvent>(rows.Count);
        foreach (var item in ordered)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (item.EventName is { } name)
            {
                events.Add(new(item.Time - origin, name, item.EventDescription));
            }
        }

        var label = $"首条设备记录 {FormatDeviceTime(origin)}（时区未确认）";
        var timeline = new RecordingTimeline(TimeSpan.Zero, ordered[^1].Time - origin, label);
        var orderedEvents = events.Concat(opticalEvents).OrderBy(item => item.Offset).ToImmutableArray();
        var recording = new BlackBoxRecording(Path.GetFileNameWithoutExtension(path), false, timeline, channels, orderedEvents);
        return new(recording, diagnostics.ToImmutable());
    }

    private static ExportMember? IdentifyMember(ZipArchiveEntry entry)
    {
        var parts = entry.FullName.Replace('\\', '/').Split('/');
        if (parts.Length < 2 || parts[^1].Length == 0)
        {
            return null;
        }

        var parent = parts[^2].ToLowerInvariant();
        if (parent is ("fcmodify" or "fiberinfo" or "loginfo" or "multierr") &&
            parts[^1].EndsWith(".csv", StringComparison.OrdinalIgnoreCase))
        {
            return new(string.Join('/', parts[..^2]), parent, entry);
        }

        for (var i = parts.Length - 2; i >= 0; i--)
        {
            if (parts[i].Equals("bboxinfo", StringComparison.OrdinalIgnoreCase))
            {
                return new(string.Join('/', parts[..i]), "bboxinfo", entry);
            }
        }

        return null;
    }

    private static async Task ReadCsvAsync(ExportMember member, List<DeviceRow> rows,
        ImmutableArray<RecordingDiagnostic>.Builder diagnostics, CancellationToken cancellationToken)
    {
        var entry = member.Entry;
        DateOnly? fiberDate = null;
        if (member.Group == "fiberinfo")
        {
            var name = Path.GetFileNameWithoutExtension(entry.FullName.Replace('\\', '/'));
            if (!DateOnly.TryParseExact(name, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date))
            {
                diagnostics.Add(new(DiagnosticSeverity.Warning, "HMI_FIBER_DATE", "光纤信息文件名须为有效的年月日（yyyyMMdd.csv）。", entry.FullName));
                return;
            }

            fiberDate = date;
        }

        using var buffer = new MemoryStream();
        try
        {
            await using var input = await entry.OpenAsync(cancellationToken).ConfigureAwait(false);
            await input.CopyToAsync(buffer, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or NotSupportedException)
        {
            diagnostics.Add(new(DiagnosticSeverity.Warning, "HMI_ENTRY", "无法解压此 ZIP 条目。", entry.FullName));
            return;
        }

        var bytes = buffer.GetBuffer().AsSpan(0, (int)buffer.Length);
        if (buffer.Length != entry.Length || ComputeCrc(bytes) != entry.Crc32)
        {
            diagnostics.Add(new(DiagnosticSeverity.Warning, "HMI_ENTRY", "解压后的长度或 CRC 校验不一致。", entry.FullName));
            return;
        }

        var firstRow = rows.Count;
        var lineNumber = 0;
        var invalidLines = 0;
        var firstInvalidLine = 0;
        var startsFiberSegment = false;
        while (!bytes.IsEmpty)
        {
            cancellationToken.ThrowIfCancellationRequested();
            lineNumber++;
            var end = bytes.IndexOf((byte)'\n');
            var item = end >= 0
                ? TryReadRow(bytes[..end], member.Group, entry.FullName, lineNumber, fiberDate, startsFiberSegment)
                : null;
            if (item is not null)
            {
                rows.Add(item);
            }

            if (item is null || item.Fiber is { HasInvalidValue: true })
            {
                invalidLines++;
                if (invalidLines == 1)
                {
                    firstInvalidLine = lineNumber;
                }
            }

            startsFiberSegment = item is null;
            if (end < 0)
            {
                break;
            }

            bytes = bytes[(end + 1)..];
        }

        if (rows.Count == firstRow)
        {
            var location = invalidLines == 0 ? string.Empty : $"首处为第 {firstInvalidLine} 行。";
            diagnostics.Add(new(DiagnosticSeverity.Warning, "HMI_CSV_FORMAT", $"此文件没有符合已识别格式的完整记录行。{location}", entry.FullName));
        }
        else if (invalidLines > 0)
        {
            diagnostics.Add(new(DiagnosticSeverity.Warning, "HMI_CSV_ROW",
                $"共有 {invalidLines} 行包含无法解析的内容或未换行结束，首处为第 {firstInvalidLine} 行。", entry.FullName));
        }
    }

    private static DeviceRow? TryReadRow(ReadOnlySpan<byte> bytes, string group, string source, int lineNumber,
        DateOnly? fiberDate, bool startsFiberSegment)
    {
        string line;
        try
        {
            line = CsvEncoding.GetString(bytes).TrimStart('\uFEFF').TrimEnd('\r');
        }
        catch (DecoderFallbackException)
        {
            return null;
        }

        var fields = group == "loginfo" ? line.Split(',', 4) : line.Split(',');
        if (fiberDate is DateOnly date)
        {
            return TryReadFiberRow(fields, date, source, lineNumber, startsFiberSegment);
        }

        if (!TryParseDeviceTime(fields[0], out var time))
        {
            return null;
        }

        var name = group switch
        {
            "loginfo" when fields is [_, var type, var code, var message] && IsInteger(type) && IsInteger(code)
                && !string.IsNullOrWhiteSpace(message) => message,
            "fcmodify" when fields is [_, var parameter, var value, ""] && parameter.Length > 0 && value.Length > 0
                => $"参数修改 {parameter}",
            "multierr" when HasIntegerFields(fields, 28) => "多级故障记录",
            _ => null
        };
        if (name is null)
        {
            return null;
        }

        var rawFields = group == "loginfo" ? $"{fields[1]},{fields[2]}" : line[(line.IndexOf(',') + 1)..^1];
        return new(time, name, DescribeEvent(time, source, lineNumber, rawFields));
    }

    private static string DescribeEvent(DateTime time, string source, int lineNumber, string rawFields) =>
        $"设备记录时间 {FormatDeviceTime(time)}\n{source} 第 {lineNumber} 行\n原始字段 {rawFields}";

    private static bool TryParseDeviceTime(ReadOnlySpan<char> value, out DateTime time)
    {
        time = default;
        // The export writes milliseconds as an unpadded integer after the final colon.
        if (value.Length is < 21 or > 23 || value[19] != ':' ||
            !DateTime.TryParseExact(value[..19], "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture,
                DateTimeStyles.None, out var second) ||
            !int.TryParse(value[20..], NumberStyles.None, CultureInfo.InvariantCulture, out var milliseconds))
        {
            return false;
        }

        time = second.AddMilliseconds(milliseconds);
        return true;
    }

    private static bool HasIntegerFields(string[] fields, int count)
    {
        if (fields.Length != count || fields[^1].Length != 0)
        {
            return false;
        }

        for (var column = 1; column < fields.Length - 1; column++)
        {
            if (!IsInteger(fields[column]))
            {
                return false;
            }
        }

        return true;
    }

    private static bool IsInteger(string value) =>
        long.TryParse(value, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out _);

    private static string FormatDeviceTime(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture);

    private static uint ComputeCrc(ReadOnlySpan<byte> bytes)
    {
        var crc = uint.MaxValue;
        foreach (var value in bytes)
        {
            crc = CrcTable[(crc ^ value) & 0xff] ^ (crc >> 8);
        }

        return ~crc;
    }

    private static uint[] CreateCrcTable()
    {
        var table = new uint[256];
        for (uint i = 0; i < table.Length; i++)
        {
            var value = i;
            for (var bit = 0; bit < 8; bit++)
            {
                value = (value & 1) == 0 ? value >> 1 : (value >> 1) ^ 0xedb88320u;
            }

            table[i] = value;
        }

        return table;
    }

    private static RecordingReadResult Failed(string code, string message, string source) =>
        new(null, [new RecordingDiagnostic(DiagnosticSeverity.Error, code, message, source)]);

    private sealed record ExportMember(string Root, string Group, ZipArchiveEntry Entry);
    private sealed record DeviceRow(DateTime Time, string? EventName, string? EventDescription, FiberRow? Fiber = null);
}

using System.IO.Compression;
using System.Text;
using BlackBox.Core;
using BlackBox.Readers.Vendor;

IRecordingReader reader = new HmiZipRecordingReader();
var temp = Directory.CreateTempSubdirectory("hmi01-verify-");
try
{
    var log = CreateZip(temp.FullName, "log-only",
        ("loginfo/20260115.csv", "\uFEFF2026-01-15 00:00:00:99,1,2,最后\r\n" +
            "\uFEFF2026-01-15 00:00:00:9,1,2,先发生,含逗号\n" +
            "2026-01-15 00:00:00:9,1,3,同时发生\n"));
    var logResult = await reader.ReadAsync(log);
    var recording = RequireRecording(logResult);
    Check(!recording.IsSimulated && recording.Channels.IsEmpty && recording.Events.Length == 3 &&
        logResult.Diagnostics is [{ Code: "HMI_NO_BBOX", Severity: DiagnosticSeverity.Info }], "单一日志类别可读取，其他类别可缺省");
    Check(recording.Timeline.AbsoluteOrigin is null && recording.Timeline.StartOffset == TimeSpan.Zero &&
        recording.Timeline.EndOffset == TimeSpan.FromMilliseconds(90) &&
        recording.Timeline.OffsetOriginLabel.Contains("00:00:00.009", StringComparison.Ordinal) &&
        recording.Events[0].Name == "先发生,含逗号" && recording.Events[0].Offset == recording.Events[1].Offset &&
        recording.Events[2].Name == "最后", "逐行 BOM、时间排序、同一时刻、毫秒整数及日志逗号");

    var fiber = CreateZip(temp.FullName, "fiber-only",
        ("现场/fiberinfo/20260115.csv", "2026-01-15 00:00:00:5,0,999999999999999999999999," +
            string.Concat(Enumerable.Repeat("0,", 27)) + "-27,\n"));
    var fiberResult = RequireRecording(await reader.ReadAsync(fiber));
    var expectedIds = Enumerable.Range(1, 10).SelectMany(unit => "ABC".Select(letter => $"fiberinfo/{letter}{unit}"));
    Check(fiberResult.Channels.Select(channel => channel.Id).SequenceEqual(expectedIds) &&
        fiberResult.Channels.All(channel => channel.Unit.Length == 0 && channel.Segments.Length == 1) &&
        fiberResult.Channels.Select(channel => channel.Segments[0].Samples.Single().Value)
            .SequenceEqual(Enumerable.Range(0, 30).Select(index => index is 1 or 29 ? 1d : 0d)) &&
        fiberResult.Events is [{ Name: "光纤误码 B1、C10", Offset.Ticks: 0, Description: { } fiberDescription }] &&
        fiberDescription.EndsWith("现场/fiberinfo/20260115.csv 第 1 行", StringComparison.Ordinal),
        "A1 至 C10 顺序准确，大小各异的非零值仅输出误码状态和单元");

    var zeroFiber = CreateZip(temp.FullName, "fiber-zero",
        ("fiberinfo/20260115.csv", "2026-01-15 00:00:00:010,0,+000,-0,\n2026-01-15 00:00:02:010,0,0,0\n"));
    var zeroResult = RequireRecording(await reader.ReadAsync(zeroFiber));
    Check(zeroResult.Events.IsEmpty && zeroResult.Timeline.EndOffset == TimeSpan.FromSeconds(2) &&
        zeroResult.Channels.Length == 3 && zeroResult.Channels.All(channel =>
            channel.Segments.Single().Samples is [{ Value: 0 }, { Value: 0 }]), "全零日保留时间范围和无误码状态");

    const string fiberMember = "现场/fiberinfo/20260115.csv";
    const string invalidFiberDate = "现场/fiberinfo/20260230.csv";
    var fiberSeries = CreateZip(temp.FullName, "fiber-series",
        ("现场/fiberinfo/20260116.csv", "2026-01-16,00:00:00:7,0,26,0,\n"),
        (fiberMember, "2026-01-15,23:59:50:5,0,20,30,\n" +
            "2026-01-15 23:59:51:5,11,坏,0,\n" +
            "2026-01-15 23:59:52:5,0,0,,\n" +
            "2026-01-15 23:59:52:5,99,-0,32,\n" +
            "2026-01-14 23:59:53:5,1,1,1,\n" +
            "2026-01-15 23:59:54:5,0,24,34,0,54,64,\n" +
            "2026-01-15 23:59:55:5,15,0,0,\n"),
        (invalidFiberDate, "2026-02-28 00:00:00:10,0,0,1,\n"));
    var seriesRead = await reader.ReadAsync(fiberSeries);
    var series = RequireRecording(seriesRead);
    Check(series.Channels.Length == 6 && series.Events.Length == 6 &&
        series.Events[2] is { Name: "光纤误码 A1、C1" } && series.Events[2].Offset == TimeSpan.FromSeconds(2) &&
        series.Events[^1].Offset == TimeSpan.FromMilliseconds(10002) && series.Timeline.EndOffset == series.Events[^1].Offset &&
        HasDiagnostic(seriesRead, "HMI_FIBER_DUPLICATE", DiagnosticSeverity.Warning, fiberMember) &&
        HasDiagnostic(seriesRead, "HMI_FIBER_DATE", DiagnosticSeverity.Warning, invalidFiberDate) &&
        HasDiagnostic(seriesRead, "HMI_CSV_ROW", DiagnosticSeverity.Warning, fiberMember), "分列时间、文件日期校验和同刻误码合并");
    var a1Series = series.Channels[0].Segments;
    var b1Series = series.Channels[1].Segments;
    Check(a1Series.Select(segment => segment.Samples.Length).SequenceEqual([3, 2, 1]) &&
        a1Series.SelectMany(segment => segment.Samples).Select(sample => sample.Value).SequenceEqual([0d, 1d, 1d, 0d, 1d, 0d]) &&
        b1Series.Select(segment => segment.Samples.Length).SequenceEqual([1, 1, 2, 1]) &&
        series.Channels[3].Segments.Single().Samples is [{ Value: 0 }], "跨日和缺测分段，坏值及省略单元不补零");

    const string validRow = "2026-01-15 00:00:00:005,1,2,完整记录\n";
    var truncated = CreateZip(temp.FullName, "truncated-csv",
        ("现场/loginfo/20260115.csv", validRow + "2026-01-15 00:00:00:006,1,2,损坏的尾"),
        ("现场/fcmodify/20260115.csv", "2026-01-15 00:00:00:010,f100,123,\n"));
    var truncatedResult = await reader.ReadAsync(truncated);
    Check(RequireRecording(truncatedResult).Events.Length == 2 &&
        truncatedResult.Diagnostics.Any(item => item is { Code: "HMI_CSV_ROW", Severity: DiagnosticSeverity.Warning,
            Source: "现场/loginfo/20260115.csv" } && item.Message.Contains("第 2 行", StringComparison.Ordinal)), "CSV 截断时保留其他行和文件");

    var badRow = CreateZip(temp.FullName, "invalid-row",
        ("loginfo/20260115.csv", validRow + "2026-01-15 00:00:00:1000,1,2,时间无效\n" +
            "2026-01-15 00:00:00:999,1,2,损坏行后仍然可读\n"));
    var badRowResult = await reader.ReadAsync(badRow);
    Check(RequireRecording(badRowResult).Events.Length == 2 &&
        HasDiagnostic(badRowResult, "HMI_CSV_ROW", DiagnosticSeverity.Warning, "loginfo/20260115.csv"), "跳过无效行并继续读取");

    var unknownLayout = CreateZip(temp.FullName, "unsupported-csv",
        ("fiberinfo/20260115.csv", "2026-01-15 00:00:00:5,1,2,3,4,\n"));
    var unknownLayoutResult = await reader.ReadAsync(unknownLayout);
    Check(unknownLayoutResult.Recording is null &&
        HasDiagnostic(unknownLayoutResult, "HMI_CSV_FORMAT", DiagnosticSeverity.Warning, "fiberinfo/20260115.csv") &&
        HasDiagnostic(unknownLayoutResult, "HMI_NO_DATA", DiagnosticSeverity.Error, unknownLayout), "未知 CSV 布局有文件诊断和无记录错误");

    const string bboxMember = "现场/bboxinfo/分批/trace.dat";
    var bbox = CreateZip(temp.FullName, "bbox-only", (bboxMember, "未知波形格式"));
    var bboxResult = await reader.ReadAsync(bbox);
    Check(bboxResult.Recording is null && HasDiagnostic(bboxResult, "HMI_BBOX_FORMAT", DiagnosticSeverity.Error, bboxMember),
        "单一未知 bboxinfo 返回错误");
    var mixed = CreateZip(temp.FullName, "mixed", (bboxMember, "未知波形格式"), ("现场/loginfo/log.csv", validRow));
    var mixedResult = await reader.ReadAsync(mixed);
    Check(RequireRecording(mixedResult).Events.Length == 1 && HasDiagnostic(mixedResult, "HMI_BBOX_FORMAT", DiagnosticSeverity.Warning, bboxMember),
        "未知 bboxinfo 存在时仍保留可读事件");

    var unknownZip = CreateZip(temp.FullName, "unrelated", ("unknown/log.csv", validRow));
    Check(HasDiagnostic(await reader.ReadAsync(unknownZip), "HMI_FORMAT", DiagnosticSeverity.Error, unknownZip), "普通 ZIP 不识别为 HMI 导出");
    var multiRoot = CreateZip(temp.FullName, "multi-root", ("设备甲/loginfo/log.csv", validRow), ("设备乙/loginfo/log.csv", validRow));
    Check(HasDiagnostic(await reader.ReadAsync(multiRoot), "HMI_ROOT", DiagnosticSeverity.Error, multiRoot), "拒绝合并不同导出目录");

    var damagedZip = Path.Combine(temp.FullName, "damaged.zip");
    await File.WriteAllBytesAsync(damagedZip, (await File.ReadAllBytesAsync(log))[..20]);
    var damagedResult = await reader.ReadAsync(damagedZip);
    Check(damagedResult.Recording is null && HasDiagnostic(damagedResult, "HMI_ZIP", DiagnosticSeverity.Error, damagedZip), "截断 ZIP 返回路径与错误");

    const string damagedMember = "loginfo/damaged.csv";
    var damagedEntry = CreateZip(temp.FullName, "damaged-entry",
        (damagedMember, "2026-01-15 00:00:00:5,1,2,crc-marker\n"), ("loginfo/good.csv", validRow));
    var archiveBytes = await File.ReadAllBytesAsync(damagedEntry);
    var crcMarker = archiveBytes.AsSpan().IndexOf("crc-marker"u8);
    archiveBytes[crcMarker] = (byte)'x';
    await File.WriteAllBytesAsync(damagedEntry, archiveBytes);
    var damagedEntryResult = await reader.ReadAsync(damagedEntry);
    Check(RequireRecording(damagedEntryResult).Events.Length == 1 &&
        HasDiagnostic(damagedEntryResult, "HMI_ENTRY", DiagnosticSeverity.Warning, damagedMember), "条目 CRC 不符时仍保留其他文件");

    var missing = Path.Combine(temp.FullName, "missing.zip");
    Check(HasDiagnostic(await reader.ReadAsync(missing), "HMI_IO", DiagnosticSeverity.Error, missing), "缺少入口文件");
    using var cancelled = new CancellationTokenSource();
    cancelled.Cancel();
    try
    {
        await reader.ReadAsync(log, cancelled.Token);
        throw new InvalidOperationException("读取未报告取消。");
    }
    catch (OperationCanceledException)
    {
        Console.WriteLine("PASS 读取前取消");
    }

}
finally
{
    temp.Delete(recursive: true);
}

static BlackBoxRecording RequireRecording(RecordingReadResult result) =>
    result.Recording ?? throw new InvalidOperationException(string.Join("\n", result.Diagnostics));

static bool HasDiagnostic(RecordingReadResult result, string code, DiagnosticSeverity severity, string source) =>
    result.Diagnostics.Any(item => item.Code == code && item.Severity == severity && item.Source == source);

static void Check(bool pass, string name)
{
    if (!pass)
    {
        throw new InvalidOperationException($"FAIL {name}");
    }

    Console.WriteLine($"PASS {name}");
}

static string CreateZip(string directory, string name, params (string Path, string Contents)[] files)
{
    var path = Path.Combine(directory, name + ".zip");
    using var stream = File.Create(path);
    using var archive = new ZipArchive(stream, ZipArchiveMode.Create);
    foreach (var file in files)
    {
        using var entry = archive.CreateEntry(file.Path, CompressionLevel.NoCompression).Open();
        entry.Write(Encoding.UTF8.GetBytes(file.Contents));
    }

    return path;
}

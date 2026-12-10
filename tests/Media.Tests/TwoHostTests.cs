using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

using static NewStore.Media.Tests.Api;

namespace NewStore.Media.Tests;

/// <summary>
/// Two Media hosts on one database and one bucket, as two pods are (Phase 5, Review Focus 4). Both expiry services tick on the
/// fixture's fake clock, so one <c>Advance</c> wakes both at once. The test asserts the outcome, never which host did the work.
/// </summary>
public sealed class TwoHostTests(ExpiryFixture media) : IClassFixture<ExpiryFixture>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Two_hosts_expire_an_upload_once()
    {
        await using var second = media.StartSecondHost();
        var errorsBefore = ErrorCount();
        var client = media.CreateClient();
        var uploads = new List<Guid>();
        for (var i = 0; i < 5; i++)
        {
            uploads.Add((await client.CreateAsync(Guid.NewGuid())).Id);
        }

        media.Clock.Advance(TimeSpan.FromHours(25));

        // Expired, and the S3 upload aborted: the second sweep's abort of an upload the first already aborted answers NoSuchUpload,
        // which counts as done, so it must not stop the row from being marked.
        await EventuallyAsync(async () =>
        {
            var rows = await RowsAsync(uploads);
            return rows.All(u => u.Status == UploadStatus.Expired && u.S3AbortedAt is not null);
        });

        // More ticks of both services change nothing and log nothing.
        for (var i = 0; i < 3; i++)
        {
            media.Clock.Advance(TimeSpan.FromHours(1));
            await Task.Delay(300, Ct);
        }

        var final = await RowsAsync(uploads);
        Assert.All(final, u =>
        {
            Assert.Equal(UploadStatus.Expired, u.Status);
            Assert.Equal("abandoned", u.FailureReason);
        });
        Assert.Equal(errorsBefore, ErrorCount());
    }

    private Task<List<Upload>> RowsAsync(List<Guid> ids) =>
        media.WithDbAsync(db => db.Uploads.AsNoTracking().Where(u => ids.Contains(u.Id)).ToListAsync(Ct));

    /// <summary>Errors logged so far, taken after the second host started and compared at the end, so what the start logged is not counted.</summary>
    private int ErrorCount() => media.Logs.Snapshot().Count(l => l.Level >= LogLevel.Error);

    private static async Task EventuallyAsync(Func<Task<bool>> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            if (await condition())
            {
                return;
            }

            await Task.Delay(100, Ct);
        }

        Assert.Fail("Not within 30 s: five uploads are Expired and aborted.");
    }
}

using System.Data.Common;

using Microsoft.EntityFrameworkCore.Diagnostics;

namespace NewStore.Community.Tests;

/// <summary>
/// Two ways for a test to step into the app's statements, both off until armed (one null check each):
/// <list type="bullet">
/// <item><see cref="Hold"/>: the next statement whose text matches waits until the returned hold is disposed, so a test can act
/// while a transaction is half done.</item>
/// <item><see cref="CrashAfterNextFlushCommit"/>: the next commit of a transaction that wrote <c>view_flushes</c> throws once it
/// has committed, so the flush stops between PostgreSQL's commit and Redis's clear, as a crashed process would.</item>
/// </list>
/// </summary>
public sealed class FlushHooks : DbCommandInterceptor, IDbTransactionInterceptor
{
    private StatementHold? _hold;
    private int _crashArmed;
    private DbTransaction? _flushTransaction;

    /// <summary>The next statement that <paramref name="matches"/> waits until the hold is disposed.</summary>
    public StatementHold Hold(Func<string, bool> matches)
    {
        var hold = new StatementHold(matches, armed => Interlocked.CompareExchange(ref _hold, null, armed));
        Volatile.Write(ref _hold, hold);
        return hold;
    }

    /// <summary>The next flush that commits throws right after the commit, once.</summary>
    public void CrashAfterNextFlushCommit() => Interlocked.Exchange(ref _crashArmed, 1);

    public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        await BeforeAsync(command, cancellationToken);
        return result;
    }

    public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        await BeforeAsync(command, cancellationToken);
        return result;
    }

    public Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
    {
        if (transaction == Volatile.Read(ref _flushTransaction) && Interlocked.Exchange(ref _crashArmed, 0) == 1)
        {
            throw new InvalidOperationException("The test crashed the flush right after its commit.");
        }

        return Task.CompletedTask;
    }

    private async Task BeforeAsync(DbCommand command, CancellationToken cancellationToken)
    {
        // The flush's own statement, in its transaction; a test's read of the table runs in none.
        if (Volatile.Read(ref _crashArmed) == 1 && command.Transaction is not null
            && command.CommandText.Contains("view_flushes", StringComparison.Ordinal))
        {
            Volatile.Write(ref _flushTransaction, command.Transaction);
        }

        // CompareExchange takes the hold atomically: exactly one statement waits, whatever the thread.
        if (Volatile.Read(ref _hold) is { } hold && hold.Matches(command.CommandText)
            && Interlocked.CompareExchange(ref _hold, null, hold) == hold)
        {
            await hold.WaitAsync(cancellationToken);
        }
    }
}

/// <summary>A statement held by <see cref="FlushHooks.Hold"/>. Disposing it lets the statement go, or disarms the hold.</summary>
public sealed class StatementHold(Func<string, bool> matches, Action<StatementHold> disarm) : IDisposable
{
    private readonly TaskCompletionSource _reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _released = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>Completes when the statement arrives and starts to wait.</summary>
    public Task Reached => _reached.Task;

    public void Dispose()
    {
        disarm(this);
        _released.TrySetResult();
    }

    internal bool Matches(string sql) => matches(sql);

    internal Task WaitAsync(CancellationToken cancellationToken)
    {
        _reached.TrySetResult();
        return _released.Task.WaitAsync(cancellationToken);
    }
}

namespace NewStore.Payments.Payments;

/// <summary>
/// When a provider session ends, and whether that end fits the caller's deadline: the rule in one place (ADR 0014, amendment of
/// 2026-12). <see cref="PaymentService"/> computes the end, checks it and sends that same value to the provider, which computes none.
/// </summary>
public static class SessionWindow
{
    /// <summary>
    /// The end of a session asked for at <paramref name="now"/>: the session's lifetime plus the margin the provider's 30-minute minimum
    /// needs (<see cref="ProviderOptions.ExpiryMargin"/>).
    /// </summary>
    public static DateTimeOffset End(DateTimeOffset now, PaymentsOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return now + options.SessionLifetime + options.Provider.ExpiryMargin;
    }

    /// <summary>
    /// True when a session that ends at <paramref name="sessionEnd"/> ends no later than <paramref name="payBy"/>, the instant the
    /// caller's hold ends; an end equal to it fits. A caller that names no deadline gets any session. <see cref="DateTimeOffset"/>
    /// compares the instants, whatever offset each value was written in.
    /// </summary>
    public static bool Fits(DateTimeOffset sessionEnd, DateTimeOffset? payBy) => payBy is null || sessionEnd <= payBy;
}

namespace NewStore.FakePay.Sessions;

/// <summary>
/// The checkout page's look: one dark theme, FakePay's violet (not the store's lime), the system's fonts and inline SVG icons. Every
/// pair of text and background colours here meets WCAG AA's 4.5:1; the walkthrough lists the measured ratios.
/// </summary>
internal static partial class CheckoutPage
{
    private const string Style = """
        :root {
          color-scheme: dark;
          --page: #0e1016; --card: #161922; --summary: #12141c; --raised: #1d2130; --line: #262b38;
          --text: #e8eaf2; --muted: #a2a8b8;
          --brand: #7c6cff; --button: #5b4be6; --button-hover: #6b5bf5; --focus: #c9c0ff;
          --warn: #ffd27a; --warn-bg: #3a2c0a; --danger: #ffc2c2; --danger-bg: #2b1418; --ok: #5ee39a; --late: #ffbf47;
          font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
          line-height: 1.5;
        }
        * { box-sizing: border-box; }
        body { margin: 0; min-height: 100vh; background: var(--page); color: var(--text); padding: 20px 16px 32px; }
        .frame { max-width: 920px; margin: 0 auto; }
        .frame.narrow { max-width: 480px; }
        .top { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
        .brand { display: inline-flex; align-items: center; gap: 10px; font-size: 1.125rem; font-weight: 700; }
        .badge { padding: 2px 10px; border: 1px solid #6b5212; border-radius: 999px; background: var(--warn-bg); color: var(--warn);
          font-size: 0.75rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
        .sheet { display: grid; overflow: hidden; border: 1px solid var(--line); border-radius: 12px; background: var(--card);
          box-shadow: 0 24px 64px rgb(0 0 0 / 0.4); }
        .summary { padding: 24px; border-bottom: 1px solid var(--line); background: var(--summary); }
        .panel { padding: 24px; }
        @media (min-width: 760px) {
          body { padding-top: 48px; }
          .wide .sheet { grid-template-columns: 1fr 1fr; }
          .summary { padding: 40px; border-bottom: 0; border-right: 1px solid var(--line); }
          .panel { padding: 40px; }
        }
        p { margin: 0; }
        .merchant { display: flex; align-items: center; gap: 10px; font-weight: 600; }
        .avatar { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--raised);
          font-size: 0.875rem; font-weight: 700; text-transform: uppercase; }
        h1 { margin: 24px 0 4px; color: var(--muted); font-size: 1rem; font-weight: 500; }
        .amount { font-size: clamp(2.5rem, 10vw, 3.5rem); font-weight: 700; letter-spacing: -0.02em; line-height: 1.1;
          font-variant-numeric: tabular-nums; }
        .details { display: grid; gap: 12px; margin: 32px 0 0; font-size: 0.875rem; }
        .details div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; padding-top: 12px;
          border-top: 1px solid var(--line); }
        .details dt { color: var(--muted); }
        .details dd { margin: 0; }
        code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.8125rem; overflow-wrap: anywhere; }
        h2 { margin: 0 0 16px; font-size: 1.125rem; }
        .note, .alert { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 20px; padding: 12px 14px; border-radius: 8px;
          font-size: 0.875rem; }
        .note { background: var(--raised); color: var(--muted); }
        .alert { border: 1px solid #6e2a33; background: var(--danger-bg); color: var(--danger); font-weight: 600; }
        svg { flex: none; }
        button { width: 100%; min-height: 48px; padding: 12px 16px; border-radius: 8px; font: inherit; font-weight: 600; cursor: pointer; }
        .primary { border: 1px solid var(--button); background: var(--button); color: #fff; }
        .primary:hover { border-color: var(--button-hover); background: var(--button-hover); }
        .secondary { border: 1px solid #6b7186; background: transparent; color: var(--text); }
        .secondary:hover { background: var(--raised); }
        button:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
        .help { margin: 8px 0 20px; color: var(--muted); font-size: 0.875rem; }
        .help:last-child { margin-bottom: 0; }
        .closed { padding: 40px 24px; text-align: center; }
        .closed h1 { margin: 16px 0 8px; color: var(--text); font-size: 1.5rem; font-weight: 700; }
        .closed .help { margin-top: 12px; }
        .status { display: inline-grid; place-items: center; width: 56px; height: 56px; border-radius: 50%; background: var(--raised); }
        .status.ok { color: var(--ok); }
        .status.late { color: var(--late); }
        .foot { margin-top: 16px; color: var(--muted); font-size: 0.8125rem; text-align: center; }
        """;

    /// <summary>FakePay's mark: an F in a violet square. Inline SVG needs no <c>xmlns</c> in HTML, so the page holds no URL.</summary>
    private const string Mark = """
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="7" fill="#7c6cff"/><path d="M10 20V8h8.5M10 14h6.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        """;

    private const string InfoIcon = """
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>
        """;

    private const string AlertIcon = """
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/></svg>
        """;

    private const string DoneIcon = """
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
        """;

    private const string ClockIcon = """
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
        """;
}

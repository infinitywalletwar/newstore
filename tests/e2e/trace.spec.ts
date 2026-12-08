import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { buyDvd, registerBuyer } from './helpers';

// Grafana answers without a sign-in, and its proxy reaches each store's own API by the data source's id (AGENTS.md, Commands).
const GRAFANA = 'http://localhost:3000';

// The services of one DVD purchase's trace (each container's OTEL_SERVICE_NAME). Not catalog, media-worker or delivery-courier:
// none of them works on the Pay call or on an event that call causes.
const SERVICES = ['nginx', 'gateway', 'orders', 'inventory', 'payments', 'fakepay', 'media', 'delivery'];

// A 1x1 transparent PNG for the map's tiles, as in delivery.spec.ts: a CI test must not depend on OpenStreetMap.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

// Tempo's answer for one trace (GET /api/traces/<id>, OpenTelemetry JSON), cut to what the test reads: `batches` is the list of
// resource spans: a resource's attributes (service.name among them) and the spans it sent. A service may have more than one.
type KeyValue = { key: string; value: { stringValue?: string } };
type TempoTrace = {
  batches?: { resource: { attributes: KeyValue[] }; scopeSpans?: { spans: { name: string }[] }[] }[];
};

// The names of the spans of each service.name in the trace.
function services(trace: TempoTrace): Map<string, string[]> {
  const byService = new Map<string, string[]>();
  for (const batch of trace.batches ?? []) {
    const service = batch.resource.attributes.find((a) => a.key === 'service.name')?.value.stringValue ?? '(none)';
    const names = (batch.scopeSpans ?? []).flatMap((s) => s.spans.map((span) => span.name));
    byService.set(service, [...(byService.get(service) ?? []), ...names]);
  }
  return byService;
}

test('one purchase is one trace through every service, in Grafana', async ({ page, request }, testInfo) => {
  test.setTimeout(180_000);
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }),
  );

  // 1. A new buyer buys the DVD. Nginx started the Pay call's trace and returned its id.
  await registerBuyer(page);
  const { payTraceId } = await buyDvd(page);
  expect(payTraceId).toMatch(/^[0-9a-f]{32}$/);

  // 2 and 3. Every service is in the trace; the callback continued it (ADR 0026), and Delivery handled the shipment inside it.
  //    Spans reach Tempo in batches, through the collector, and one service's spans can come in more than one batch (a parent
  //    span ends after its children), so the poll waits for the two spans as well as the eight services. The last answer is
  //    kept (below): when something is missing, its spans show where the trace stopped.
  let trace: TempoTrace = {};
  try {
    await expect
      .poll(
        async () => {
          const response = await request.get(`${GRAFANA}/api/datasources/proxy/uid/tempo/api/traces/${payTraceId}`);
          trace = response.ok() ? ((await response.json()) as TempoTrace) : {};
          const spans = services(trace);
          return {
            services: [...spans.keys()],
            paymentCallback: [...spans.values()].flat().includes('payment callback'),
            deliveryProcess: spans.get('delivery')?.includes('process orders.orders') ?? false,
          };
        },
        { timeout: 90_000, intervals: [2_000], message: `trace ${payTraceId} in Tempo` },
      )
      .toEqual({ services: expect.arrayContaining(SERVICES), paymentCallback: true, deliveryProcess: true });
  } finally {
    // A file in the test's output folder (test-results/, which CI uploads when the job fails), attached to the report as well.
    const file = testInfo.outputPath('trace.json');
    await writeFile(file, JSON.stringify(trace, null, 2));
    await testInfo.attach('trace.json', { path: file, contentType: 'application/json' });
  }

  // 4. Loki has a line of Orders with the same trace id: the trace id is the correlation id.
  await expect
    .poll(
      async () => {
        const response = await request.get(`${GRAFANA}/api/datasources/proxy/uid/loki/loki/api/v1/query_range`, {
          params: { query: `{service_name="orders"} | trace_id="${payTraceId}"` },
        });
        if (!response.ok()) {
          return 0;
        }
        const body = (await response.json()) as { data: { result: { values: unknown[] }[] } };
        return body.data.result.reduce((lines, stream) => lines + stream.values.length, 0);
      },
      { timeout: 60_000, intervals: [2_000], message: `lines of orders with trace_id ${payTraceId}` },
    )
    .toBeGreaterThanOrEqual(1);
});

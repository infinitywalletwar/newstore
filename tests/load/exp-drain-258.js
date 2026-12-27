// Experiment 1 of issue #258 (branch exp/drain-258 only; never merged): rollout.js's load, with its options and its
// thresholds unchanged (imported, not copied), and one record per request so that a request can be followed through
// Envoy, the gateway and Catalog by the trace id Envoy returns as X-Trace-Id (deploy/helm/platform/templates/gateway.yaml).
//
// The record goes through console.log; deploy/kind/exp-drain-258/run.sh starts k6 with --console-output, so the records land
// in a file of their own ("redirects the console logging to the provided output file", internal/cmd/options.go at k6 v2.4.0).
import http from 'k6/http';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

export { options } from './rollout.js';

const ORIGIN = __ENV.ORIGIN || 'https://localhost:8443';
// The same metric as rollout.js's: k6's registry returns the existing metric for a name it already has with the same
// type (metrics/registry.go at v2.4.0, NewMetric), so the threshold server_errors: count==0 counts these too.
const serverErrors = new Counter('server_errors');

export default function () {
  const t0 = Date.now();
  const response = http.get(`${ORIGIN}/api/videos`, { tags: { name: 'search' } });
  const t1 = Date.now();
  if (response.status >= 500) {
    serverErrors.add(1);
  }
  const timings = response.timings;
  console.log(
    JSON.stringify({
      t0,
      t1,
      vu: exec.vu.idInTest,
      iter: exec.scenario.iterationInTest,
      status: response.status,
      error: response.error_code || 0,
      proto: response.proto,
      trace: response.headers['X-Trace-Id'] || '',
      blocked: timings.blocked,
      connecting: timings.connecting,
      tls: timings.tls_handshaking,
      sending: timings.sending,
      waiting: timings.waiting,
      receiving: timings.receiving,
      duration: timings.duration,
    }),
  );
}

// A steady load through the front door while pods are replaced (tests/load/README.md, "rollout.js"). Nothing here is fast or
// hard for the stack: 50 searches a second is a load any copy serves. The test is that none of them fails while a rollout, a
// node drain, a consumer's stop or a failed release goes on beside it.
//
// The front door's certificate is signed by the cluster's CA newstore-ca. k6 is a Go program, and Go reads the trusted roots
// from SSL_CERT_FILE when it is set (https://pkg.go.dev/crypto/x509#SystemCertPool), so the scripts that start this one mount the
// CA's certificate and set that variable (deploy/kind/lib.sh, start_load): the certificate is checked, not skipped.
import http from 'k6/http';
import { Counter } from 'k6/metrics';

const ORIGIN = __ENV.ORIGIN || 'https://localhost:8443';
// 50 a second for 120 s beside a rollout. deploy/kind/autoscaling-proof.sh asks for more, to make an HPA act.
const RATE = Number(__ENV.RATE || '50');
const DURATION = __ENV.DURATION || '120s';
// Two VUs for each request a second carry the rate up to a mean latency of 2 s.
const VUS = 2 * RATE;
// Whether a dropped arrival fails the run; a failed request and a 5xx fail it either way (ADR 0034):
//  - gate, the default: it does. The rolling restart on every pull request, the consumers' stop and the rollback.
//  - report: it cannot fail; k6 still counts the drops, and the script that ran k6 prints them and warns
//    (judge_load in deploy/kind/lib.sh). The drain, deploy/kind/rollout-proof.sh --drain: on GitHub's runners a drain
//    starves the runner's CPU and k6 drops arrivals while no request fails (#258; the owner, 2026-12-30).
const DROPPED_ARRIVALS = __ENV.DROPPED_ARRIVALS || 'gate';
if (!['gate', 'report'].includes(DROPPED_ARRIVALS)) {
  throw new Error(`DROPPED_ARRIVALS is gate or report, not '${DROPPED_ARRIVALS}'`);
}

const serverErrors = new Counter('server_errors');

export const options = {
  scenarios: {
    steady: {
      // A constant arrival rate: a request starts every 20 ms whether or not the last one has answered, as users arrive. A
      // closed loop of VUs would instead slow down while a pod is slow, and hide what a slow moment costs.
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      // Every VU exists before the first request: k6 never has to make one in the middle of the run (tests/load/README.md, #102).
      preAllocatedVUs: VUS,
      maxVUs: VUS,
    },
  },
  thresholds: {
    // No failed request: "By default requests with status codes between 200 and 399 are considered "expected""
    // (https://grafana.com/docs/k6/latest/javascript-api/k6-http/set-response-callback/), and http_req_failed is "The rate of
    // failed requests according to setResponseCallback" (https://grafana.com/docs/k6/latest/using-k6/metrics/reference/).
    http_req_failed: ['rate==0'],
    // A 5xx is counted on its own as well, so the summary says which kind of failure it was.
    server_errors: ['count==0'],
    // k6 started every arrival the scenario asked for: 50 × 120 = 6,000 requests by default. With report the threshold
    // cannot fail; it keeps the metric in the summary export, at 0 too, which judge_load reads.
    dropped_iterations: [DROPPED_ARRIVALS === 'gate' ? 'count==0' : 'count>=0'],
  },
};

export default function () {
  const response = http.get(`${ORIGIN}/api/videos`, { tags: { name: 'search' } });
  if (response.status >= 500) {
    serverErrors.add(1);
  }
}

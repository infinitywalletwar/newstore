// Prints a response a load test did not expect, so that a failure names its status and its component (#300): the
// scenario, the request's name, the status, the X-Trace-Id the front door returns (.claude/rules/telemetry.md: the trace id is the
// correlation id) and the first 300 characters of the body. Output only: every check, threshold and metric stays as it
// was, and the caller's check still decides. Each function swallows its own errors, because it runs just before the
// caller's check and an error would skip that check. Imported by last-copy.js and keycloak.js.
//
// At most LINES_PER_VU lines a VU. k6 gives its VUs no shared state, so a count across the whole run is not possible here:
// a run where one buyer fails prints one line, and a run where everything fails prints one line a VU at most.
import exec from 'k6/execution';

const LINES_PER_VU = 1;
const BODY_CHARS = 300;
let printed = 0;

function scenarioName() {
  try {
    return exec.scenario.name;
  } catch (e) {
    // setup() and teardown() run outside any scenario.
    return 'setup or teardown';
  }
}

// Prints `res` as unexpected, if this VU has lines left. A line that could not be made does not count.
export function logUnexpected(res, name) {
  try {
    if (printed >= LINES_PER_VU || !res) {
      return;
    }
    const trace = (res.headers && res.headers['X-Trace-Id']) || '-';
    const body = res.body === null || res.body === undefined ? '' : String(res.body).slice(0, BODY_CHARS);
    const error = res.error ? ` error=${JSON.stringify(res.error)}` : '';
    console.warn(`unexpected response: scenario=${scenarioName()} request=${name} status=${res.status} X-Trace-Id=${trace}${error} body=${JSON.stringify(body)}`);
    printed++;
  } catch (e) {
    // Output only: the caller's check runs next and decides.
  }
}

// Prints `res` as unexpected unless its status is one of `statuses`.
export function expectStatus(res, name, ...statuses) {
  try {
    if (res && !statuses.includes(res.status)) {
      logUnexpected(res, name);
    }
  } catch (e) {
    // Output only, as above.
  }
}

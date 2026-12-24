// Two jobs through the gateway (tests/load/README.md):
//  - the burst (scenarios last_copy and expiry): BUYERS buyers (1,000 by default) fight for the last 10 copies at once, and the winners pay. It is the
//    correctness test: exactly 10 orders complete with distinct copy numbers 1..10, expired holds go back on sale, nobody gets a
//    5xx. Its latency bound is soft (BURST_P99_MS), and on kind it is printed, not gated (LATENCY_BOUNDS=steady).
//  - the steady load (scenario steady): buyers arrive at a rate that ramps up and holds, nobody is refused. It is the latency
//    rule: reserve p99 under P99_MS (1 s on the Mac), with enough VUs to reach it (STEADY_VUS).
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

import { BUYER_PASSWORD, createUsers, ensureK6Client, getPasswordPolicy, passwordToken, setPasswordPolicy } from './keycloak.js';
import { expectStatus, logUnexpected } from './unexpected.js';

// Compose passes the container URLs (compose.load.yaml); the defaults are the Mac's published ports.
const BASE_URL = __ENV.BASE_URL || 'http://localhost:8100';
const FAKEPAY_URL = __ENV.FAKEPAY_URL || 'http://localhost:8105';
const P99_MS = __ENV.P99_MS || '1000';
const BURST_P99_MS = __ENV.BURST_P99_MS || '3000';
// Which latency bounds gate the run; the correctness thresholds (in options) always do (ADR 0036):
//  - on, the default (Compose, the Mac, compose-smoke): the burst's p99, the steady load's p99 and dropped_iterations.
//  - steady (kind's latency gate, from k6 on the runner through the front door): the steady load's p99 and
//    dropped_iterations. The burst's p99 is measured, and CI prints it against BURST_P99_MS, with a warning when it is
//    over (the owner, 2026-12-23): on the slowest shared runners it passed 8 s while every copy sold right.
//  - report (compose-smoke and kind's front door on a CPU model of slow_cpu_models in tests/load/lib.sh, the AMD EPYC
//    7763): none. All three are measured, and CI prints them against their bounds, with a warning when one is over (the
//    owner, 2026-12-23 and 2026-12-24): there the stack served fewer buys a second than offered while every copy sold
//    right.
//  - off (kind's Job k6, deploy/kind/k6-job.yaml): none. On GitHub's AWS-hosted runners the pod network between the
//    gateway and the Job stalls for about a minute (#261).
const LATENCY_BOUNDS = __ENV.LATENCY_BOUNDS || 'on';
if (!['on', 'steady', 'report', 'off'].includes(LATENCY_BOUNDS)) {
  throw new Error(`LATENCY_BOUNDS is on, steady, report or off, not '${LATENCY_BOUNDS}'`);
}
// The overlay's one source for the reservation TTL (compose.load.yaml gives the same number to Inventory). 30 s, not 3 s: a
// winner's 201 arrives after Inventory committed the hold (Orders saves its order after reserving), and on a slow CI runner the
// burst's reserve took up to 5.6 s (#102). The sweep interval is the overlay's 1 s.
const RESERVATION_TTL_SECONDS = Number(__ENV.RESERVATION_TTL_SECONDS || '30');
const SWEEP_SECONDS = 1;
const COPIES = 10;
// The burst's size: buyers who press Buy at the same moment for the COPIES copies. 1,000 on Compose and the Mac; kind's Job
// sets a lighter load (deploy/kind/k6-job.yaml, ADR 0036), still far more buyers than copies, so the race stays real.
const BUYERS = Number(__ENV.BUYERS || '1000');
// Editions are a creator's to make (C-1): the script signs in as the sample creator who owns this sample video, "Sourdough in Zero
// Gravity". Inventory asks Catalog who owns it, so the stack must be seeded.
const VIDEO_ID = '00000000-0000-7000-8001-000000000011';
const CREATOR = 'orbital-kitchen';
// No default: compose.load.yaml passes it, and setup() fails with a message when it is missing.
const CREATOR_PASSWORD = __ENV.CREATOR_PASSWORD;
const JSON_HEADERS = { 'Content-Type': 'application/json' };
// Test-only: with one hash iteration the buyers (USER_COUNT, below) can be created and signed in within minutes. Unsafe anywhere
// else (README).
const WEAK_POLICY = 'hashAlgorithm(pbkdf2-sha256) and hashIterations(1)';
// Every buyer signs in on its own and then waits for this moment, so the reserves are as simultaneous as the VUs allow.
const START_DELAY_MS = 20_000;
// The steady scenario: 300 buyers a second is about a million buys an hour, far above what Phase 1 expects, and it is a rate this
// stack serves (the 1,000 buyers of the burst arrive within 0.3 s, a rate of 3,000 a second, which no single Mac VM serves under
// 1 s: tests/load/README.md). It ramps from 10 a second for 15 s so the processes and pools grow into it, then holds for 10 s.
// kind's Job sets a lower rate (ADR 0036): one 4-CPU CI runner hosts the whole cluster.
const STEADY_RATE = Number(__ENV.STEADY_RATE || '300');
const STEADY_START_RATE = 10;
const STEADY_RAMP_SECONDS = 15;
const STEADY_HOLD_SECONDS = 10;
// Every buy the steady load starts: 5,325 at 300 a second ((10 + 300) / 2 × 15 + 300 × 10), 1,825 at kind's 100.
const STEADY_ARRIVALS = ((STEADY_START_RATE + STEADY_RATE) / 2) * STEADY_RAMP_SECONDS + STEADY_RATE * STEADY_HOLD_SECONDS;
// Enough VUs that k6 runs out of them only after the steady bound P99_MS is broken, so "nothing dropped" is no stricter than
// the bound (#102). k6 starts the arrivals evenly and a VU runs one at a time (k6 docs, arrival-rate VU allocation): when every
// VU is busy, at most STEADY_RATE × the bound of them started within the last bound's length, and the others have run longer
// than the bound. Make those others 1 % of the arrivals and one more: that many buys at or over the bound put the p99 there too,
// up to what a VU's first buy adds, its new connection, which the reserve's duration does not count (the sign-in is in the warm-up).
// It is k6's estimate "[median_iteration_duration * rate] + constant_for_variance" with the bound as the duration and the p99's
// 1 % as the constant: 1,105 VUs in compose-smoke (300 a second, 3.5 s), 370 on kind's front door (100, 3.5 s), 355 on the Mac
// (300, 1 s). Every VU signs in once, in the warm-up below, before the measured window.
// kind's Job sets STEADY_VUS itself (deploy/kind/k6-job.yaml): it gates no latency, so it keeps the 200 it had.
const STEADY_VUS = __ENV.STEADY_VUS
  ? Number(__ENV.STEADY_VUS)
  : Math.ceil((STEADY_RATE * Number(P99_MS)) / 1000) + Math.ceil(STEADY_ARRIVALS / 100) + 1;
if (!Number.isInteger(STEADY_VUS) || STEADY_VUS < 1) {
  throw new Error(`STEADY_VUS is a whole number above 0, not '${__ENV.STEADY_VUS}'`);
}
// A buyer for every VU: the burst's BUYERS, the expiry scenario's ten holders and ten new buyers, and one for each steady VU, which
// signs in as buyer (its VU id - 1). k6 numbers VUs from 1 ("sequentially generated starting from ... one", k6-execution), and
// this test has BUYERS + COPIES + STEADY_VUS of them, so no two steady VUs share a buyer and meet each other's open order.
const USER_COUNT = BUYERS + 2 * COPIES + STEADY_VUS;
// Buyers sign in once per VU and buy from many editions in turn, so a buyer is not handed its own open order back (a 200, not a
// reservation) while its hold is still open. With the 30 s TTL a VU must not come back to an edition at all during the run: the
// scenario lasts 25 s, so the threshold steady_vu_turns (below) fails if any VU reaches its 101st edition.
const STEADY_EDITIONS = 100;
// The expiry scenario waits for the TTL, the sweep and a margin after the burst starts; the steady load starts after it has
// finished, so the expiry scenario's pays and polls do not disturb the steady numbers.
const EXPIRY_WAIT_SECONDS = RESERVATION_TTL_SECONDS + SWEEP_SECONDS + 2;
const STEADY_START = `${Math.ceil(START_DELAY_MS / 1000 + EXPIRY_WAIT_SECONDS + 15)}s`;
// The warm-up (the owner's ruling, 2026-12-24): signing in is the load generator's own preparation, not what the steady
// bound measures. Signed in on their first turns, 1,105 VUs asked Keycloak for up to about 200 tokens a second while it
// issued at most about 100, and the last of them signed in 19.7 and 21.4 s into the steady load, inside the hold
// (tests/load/README.md, "The sign-in warm-up"). So the steady scenario starts with STEADY_WARMUP_SECONDS at
// STEADY_VUS / STEADY_WARMUP_HANDOUT_SECONDS arrivals a second, in which an arrival only signs its VU in (if it has not yet)
// and buys nothing; the last seconds are slack for slow sign-ins. A 1 s step down to STEADY_START_RATE follows, still
// warm-up, and then the measured window: the same ramp and hold as before, with the same thresholds. The warm-up's sign-ins
// are tagged steady-login, which no threshold names; a failed one fails 'signed in' and so `checks`, as any sign-in does.
// It adds STEADY_WARMUP_SECONDS + 1 s to the run.
const STEADY_WARMUP_SECONDS = 20;
const STEADY_WARMUP_HANDOUT_SECONDS = 15;
const STEADY_WARMUP_RATE = Math.ceil(STEADY_VUS / STEADY_WARMUP_HANDOUT_SECONDS);
const STEADY_MEASURED_FROM_MS = (STEADY_WARMUP_SECONDS + 1) * 1000;

const copiesConfirmed = new Counter('copies_confirmed');
const soldOut = new Counter('sold_out');
const serverErrors = new Counter('server_errors');
// How long after `startAt` a VU was ready (0 or less: it waited for the others). A positive p95 means the burst was spread out.
const lateStart = new Trend('late_start_ms');
// The turn number (1 for the first buy) of every steady iteration. Its max is the most editions one VU walked through.
const steadyVuTurns = new Trend('steady_vu_turns');
// The steady VUs' sign-ins: in the warm-up, and in the measured window (a VU the warm-up never reached; k6 does not
// promise which VU runs an arrival). And when each one finished, in seconds after the steady scenario started.
const steadyWarmupSignins = new Counter('steady_warmup_signins');
const steadyLateSignins = new Counter('steady_late_signins');
const steadySigninAt = new Trend('steady_signin_at_s');

// VU-local state of the steady scenario: each VU signs in once.
let steadyToken = null;
let steadyTurn = 0;

// A 409 is an answer the test expects, not a failed request.
http.setResponseCallback(http.expectedStatuses(200, 201, 204, 409));

// The latency bounds, as LATENCY_BOUNDS chooses (above). The correctness thresholds (in options) always apply.
const steadyBounds = {
  'http_req_duration{name:reserve-steady}': ['p(99)<' + P99_MS],
  // "The number of iterations that weren't started due to lack of VUs (for the arrival-rate executors)" (k6 metrics reference).
  // With STEADY_VUS a drop means, up to the connection time of a VU's first buy, that over 1 % of the steady
  // buys reached P99_MS, so it fails with the p99 bound, not before it; it also says the run measured fewer buys than asked.
  // Before, the steady load had 2 VUs for each buy a second (600 at 300), all busy once the buys averaged 2 s: CI failed on
  // drops alone with the p99 at 2.16 to 2.5 s (#102).
  dropped_iterations: ['count==0'],
};
const latencyThresholds = {
  on: {
    // The burst's bound is soft: 1,000 buyers in 0.3 s queue at every hop (tests/load/README.md). The rule is the steady load's.
    'http_req_duration{name:reserve}': ['p(99)<' + BURST_P99_MS],
    ...steadyBounds,
  },
  steady: {
    // Cannot fail: it only makes k6 keep the burst's reserves as a metric of their own, so the summary prints their p99.
    'http_req_duration{name:reserve}': ['p(99)>=0'],
    ...steadyBounds,
  },
  // None can fail; each keeps its metric in the summary, which CI reads (report_latency in tests/load/lib.sh).
  report: {
    'http_req_duration{name:reserve}': ['p(99)>=0'],
    'http_req_duration{name:reserve-steady}': ['p(99)>=0'],
    dropped_iterations: ['count>=0'],
  },
  off: {},
}[LATENCY_BOUNDS];

export const options = {
  setupTimeout: '5m',
  scenarios: {
    last_copy: {
      executor: 'per-vu-iterations',
      exec: 'lastCopy',
      vus: BUYERS,
      iterations: 1,
      maxDuration: '3m',
    },
    // Ten buyers hold the second edition's ten copies and never pay. The overlay's TTL and 1 s sweep give the copies back,
    // and ten new buyers get them and pay.
    expiry: {
      executor: 'per-vu-iterations',
      exec: 'expiry',
      vus: COPIES,
      iterations: 1,
      maxDuration: '3m',
    },
    // Starts after the burst and the expiry scenario have finished (STEADY_START), with the warm-up (above).
    steady: {
      executor: 'ramping-arrival-rate',
      exec: 'steady',
      startTime: STEADY_START,
      startRate: STEADY_WARMUP_RATE,
      timeUnit: '1s',
      // All STEADY_VUS exist before the scenario starts. k6 docs: "allocating VUs as the test runs can overload the load generator
      // and skew results" and "In almost all cases, the best thing to do is to pre-allocate the number of VUs you need beforehand"
      // (arrival-rate-vu-allocation). With 150 here and a ceiling of 600, CI dropped 39 and 109 iterations while k6 allocated VUs at
      // 185 to 220 busy (#102). maxVUs equals preAllocatedVUs, so dropped_iterations means every VU was busy.
      preAllocatedVUs: STEADY_VUS,
      maxVUs: STEADY_VUS,
      stages: [
        // The warm-up: sign-ins only.
        { target: STEADY_WARMUP_RATE, duration: `${STEADY_WARMUP_SECONDS}s` },
        { target: STEADY_START_RATE, duration: '1s' },
        // The measured window.
        { target: STEADY_RATE, duration: `${STEADY_RAMP_SECONDS}s` },
        { target: STEADY_RATE, duration: `${STEADY_HOLD_SECONDS}s` },
      ],
    },
  },
  thresholds: {
    checks: ['rate==1'],
    copies_confirmed: ['count==10'],
    // Every buyer but the COPIES winners gets a clean sold-out: 990 of 1,000 by default.
    sold_out: ['count==' + (BUYERS - COPIES)],
    http_req_failed: ['rate==0'],
    server_errors: ['count==0'],
    // A guard that names its cause: it fails when a steady VU reaches its 101st edition, because the VU would meet its own open
    // order (a 200, not a 201) and 'steady: the buy is 201' would fail for that reason. Raise STEADY_EDITIONS if it ever does.
    steady_vu_turns: ['max<=' + STEADY_EDITIONS],
    // Not limits: with a threshold on the tag, the k6 summary printed that tag's own line in every run, which the README's table reads.
    'http_req_duration{name:login}': ['p(99)<60000'],
    'http_req_duration{name:pay}': ['p(99)<60000'],
    'http_req_duration{name:fakepay-pay}': ['p(99)<60000'],
    'http_req_duration{name:poll}': ['p(99)<60000'],
    ...latencyThresholds,
  },
};

// Buyer i's username. Each VU computes it rather than reading a list from setup()'s data: "each VU has access to a fresh
// copy of whatever data the setup() function returns", and "If the data returned by the setup() function is large, it
// will consume more memory" (k6, test lifecycle). With a list of USER_COUNT names in every VU, k6 reached 923 MiB of its 1 GiB
// in compose-smoke once the steady VUs followed the bound.
function userName(i) {
  return `k6-buyer-${i}`;
}

function call(method, path, body, name, token) {
  const headers = token ? { ...JSON_HEADERS, Authorization: `Bearer ${token}` } : JSON_HEADERS;
  const res = http.request(method, `${BASE_URL}${path}`, body === null ? null : JSON.stringify(body), { headers, tags: { name } });
  if (res.status >= 500) {
    serverErrors.add(1);
    logUnexpected(res, name);
  }
  return res;
}

function createEdition(creatorToken, copies = COPIES) {
  const res = call('POST', '/api/editions', { videoId: VIDEO_ID, format: 'Digital', price: 9.99, copies }, 'create-edition', creatorToken);
  expectStatus(res, 'create-edition', 201);
  check(res, { 'edition created': (r) => r.status === 201 });
  return res.json('id');
}

export function setup() {
  if (!CREATOR_PASSWORD) {
    throw new Error('CREATOR_PASSWORD is not set: pass the sample creator\'s password, for example -e CREATOR_PASSWORD=<password>.');
  }
  const started = Date.now();
  const oldPolicy = getPasswordPolicy();
  setPasswordPolicy(WEAK_POLICY);
  try {
    ensureK6Client();
    createUsers(Array.from({ length: USER_COUNT }, (_, i) => userName(i)), 50);
    const creatorToken = passwordToken(CREATOR, CREATOR_PASSWORD);
    const first = createEdition(creatorToken);
    const second = createEdition(creatorToken);
    const steady = Array.from({ length: STEADY_EDITIONS }, () => createEdition(creatorToken, 1000));
    console.log(`setup took ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return { first, second, steady, creatorToken, oldPolicy, startAt: Date.now() + START_DELAY_MS };
  } catch (e) {
    // teardown() does not run when setup() throws, so put the policy back here.
    setPasswordPolicy(oldPolicy);
    throw e;
  }
}

function waitForStart(startAt) {
  const wait = startAt - Date.now();
  lateStart.add(-wait);
  if (wait > 0) {
    sleep(wait / 1000);
  }
}

// Pay can answer 409 order-busy or 503: both are retryable. Anything else is final.
function pay(orderId, token) {
  let res;
  for (let attempt = 1; attempt <= 3; attempt++) {
    res = call('POST', `/api/orders/${orderId}/pay`, null, 'pay', token);
    const retryable = res.status === 503 || (res.status === 409 && res.json('type') === 'urn:newstore:problem:order-busy');
    if (!retryable) {
      break;
    }
    sleep(0.1);
  }
  return res;
}

// A winner's way: pay at FakePay's test endpoint, then poll until Completed. Returns the copy number, or null.
function payAndWait(orderId, token) {
  const paid = pay(orderId, token);
  expectStatus(paid, 'pay', 200);
  check(paid, { 'pay is 200': (r) => r.status === 200 });
  if (paid.status !== 200) {
    return null;
  }
  const sessionId = paid.json('checkoutUrl').split('/').pop();
  const card = http.post(`${FAKEPAY_URL}/test/sessions/${sessionId}/pay`, null, { tags: { name: 'fakepay-pay' } });
  expectStatus(card, 'fakepay-pay', 204);
  check(card, { 'fakepay pay is 204': (r) => r.status === 204 });

  // Every 500 ms for up to 60 s.
  for (let i = 0; i < 120; i++) {
    const order = call('GET', `/api/orders/${orderId}`, null, 'poll', token);
    if (order.status === 200 && order.json('status') === 'Completed') {
      return order.json('copyNumber');
    }
    sleep(0.5);
  }
  check(null, { 'order completed within 60 s': () => false });
  return null;
}

function buy(editionId, token) {
  return call('POST', '/api/orders', { editionId }, 'reserve', token);
}

export function lastCopy(data) {
  const token = passwordToken(userName(exec.scenario.iterationInTest), BUYER_PASSWORD);
  waitForStart(data.startAt);
  const order = buy(data.first, token);

  if (order.status === 201) {
    const number = payAndWait(order.json('id'), token);
    check(null, { 'a winner got a copy number': () => number !== null && number >= 1 });
    copiesConfirmed.add(1);
  } else if (order.status === 409 && order.json('type') === 'urn:newstore:problem:sold-out') {
    soldOut.add(1);
  } else {
    logUnexpected(order, 'reserve');
    check(order, { 'order is 201 or 409 sold-out': () => false });
  }
}

export function expiry(data) {
  const i = exec.scenario.iterationInTest;
  const holderToken = passwordToken(userName(BUYERS + i), BUYER_PASSWORD);
  const buyerToken = passwordToken(userName(BUYERS + COPIES + i), BUYER_PASSWORD);
  waitForStart(data.startAt);

  // The holder never pays. Its order stays Reserved with a past reservedUntil until a Pay heals it (ADR 0017), so the proof
  // that the copy is back on sale is the new buyer's 201 and the numbers 1..10 in teardown, not the old order's status.
  const held = buy(data.second, holderToken);
  expectStatus(held, 'reserve', 201);
  check(held, { 'expiry: the hold is 201': (r) => r.status === 201 });

  // TTL + sweep + margin.
  sleep(EXPIRY_WAIT_SECONDS);

  const again = buy(data.second, buyerToken);
  expectStatus(again, 'reserve', 201);
  check(again, { 'expiry: a new buyer after expiry gets 201': (r) => r.status === 201 });
  if (again.status === 201) {
    const number = payAndWait(again.json('id'), buyerToken);
    check(null, { 'expiry: the new buyer got a copy number': () => number !== null && number >= 1 });
  }
}

// One arrival of the steady load. Nobody is refused: the editions have far more copies than the holds that exist at once.
// In the warm-up it only signs the VU in; in the measured window it buys.
export function steady(data) {
  const elapsedMs = Date.now() - exec.scenario.startTime;
  const measured = elapsedMs >= STEADY_MEASURED_FROM_MS;
  if (steadyToken === null) {
    // A buyer of this VU's own (USER_COUNT).
    steadyToken = passwordToken(userName(exec.vu.idInTest - 1), BUYER_PASSWORD, 'steady-login');
    (measured ? steadyLateSignins : steadyWarmupSignins).add(1);
    steadySigninAt.add((Date.now() - exec.scenario.startTime) / 1000);
  }
  if (!measured) {
    return;
  }
  const edition = data.steady[(exec.vu.idInTest + steadyTurn++) % STEADY_EDITIONS];
  steadyVuTurns.add(steadyTurn);
  const order = call('POST', '/api/orders', { editionId: edition }, 'reserve-steady', steadyToken);
  expectStatus(order, 'reserve-steady', 201);
  check(order, { 'steady: the buy is 201': (r) => r.status === 201 });
}

function numbersAreOneToTen(editionId, label, creatorToken) {
  // Every route through the gateway needs a token, the edition read too.
  const headers = { Authorization: `Bearer ${creatorToken}` };
  const edition = http.get(`${BASE_URL}/api/editions/${editionId}`, { headers, tags: { name: 'check-edition' } }).json();
  const copies = http.get(`${BASE_URL}/api/editions/${editionId}/copies`, { headers, tags: { name: 'check-copies' } }).json();
  const numbers = copies.map((c) => c.number).sort((a, b) => a - b);
  check(null, {
    [`${label}: copiesLeft is 0`]: () => edition.copiesLeft === 0,
    [`${label}: copiesSold is ${COPIES}`]: () => edition.copiesSold === COPIES,
    [`${label}: copy numbers are exactly 1..${COPIES}`]: () =>
      numbers.length === COPIES && numbers.every((n, i) => n === i + 1),
  });
}

export function teardown(data) {
  try {
    numbersAreOneToTen(data.first, 'first edition', data.creatorToken);
    numbersAreOneToTen(data.second, 'second edition', data.creatorToken);
  } finally {
    // Put the realm's policy back even when a check above throws.
    setPasswordPolicy(data.oldPolicy);
  }
}

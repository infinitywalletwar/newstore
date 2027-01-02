// USERS users (1,000 by default) like one video and report a view at the same moment, then do both again
// (tests/load/README.md, "social.js"; the design's "not proven" row 1). It is the proof of 8a's counters: after the first
// pass the video shows exactly USERS more likes and views than before the run, and the second pass by the same users
// changes neither. The burst's latency is recorded (burst_like_duration, burst_view_duration), not gated.
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Gauge, Trend } from 'k6/metrics';

import { BUYER_PASSWORD, createUsers, ensureK6Client, getPasswordPolicy, passwordToken, setPasswordPolicy } from './keycloak.js';
import { expectStatus } from './unexpected.js';

// Compose passes the gateway's container URL (CI's compose-smoke); kind's front door passes https://localhost:8443
// (deploy/kind/k6-front-door.sh). The default is the Mac's published gateway port.
const BASE_URL = __ENV.BASE_URL || 'http://localhost:8100';
// 1,000 on Compose and the Mac; CI's kind-smoke passes -e USERS=250, as kind's last copy has 250 buyers (ADR 0036).
const USERS = Number(__ENV.USERS || '1000');
if (!Number.isInteger(USERS) || USERS < 1) {
  throw new Error(`USERS is a whole number above 0, not '${__ENV.USERS}'`);
}
// The seeded video "Sourdough in Zero Gravity" of the channel orbital-kitchen (tests/e2e/social.spec.ts likes it too).
const VIDEO_ID = '00000000-0000-7000-8001-000000000011';
// Test-only, as in last-copy.js: with one hash iteration the users can be created and signed in within seconds. Unsafe
// anywhere else (tests/load/README.md).
const WEAK_POLICY = 'hashAlgorithm(pbkdf2-sha256) and hashIterations(1)';
// Every user signs in on its own, then waits for the pass's moment, so the calls are as simultaneous as the VUs allow.
const START_DELAY_MS = 20_000;
// The plan's bound: after the first pass the counts reach Catalog within POLL_SECONDS of its moment; after the second they
// stay as they are for POLL_SECONDS. Catalog's card is read every POLL_EVERY_SECONDS.
const POLL_SECONDS = 60;
const POLL_EVERY_SECONDS = 2;
// The second pass's moment comes when the first pass's poll is over at the latest. Its users start signing in
// AGAIN_SIGNIN_SECONDS before it: the scenario's startTime is an offset "since the start of the test" (k6's scenario options),
// and wherever k6 counts that from, they then wait for the moment setup() fixed.
const AGAIN_AFTER_MS = (POLL_SECONDS + 2) * 1000;
const AGAIN_SIGNIN_SECONDS = 30;
const AGAIN_START = `${(START_DELAY_MS + AGAIN_AFTER_MS) / 1000 - AGAIN_SIGNIN_SECONDS}s`;

// How far the card's counts moved from the baseline after each pass; every one must be USERS (the thresholds).
const likesAfterBurst = new Gauge('likes_added_after_burst');
const viewsAfterBurst = new Gauge('views_added_after_burst');
const likesAfterAgain = new Gauge('likes_added_after_again');
const viewsAfterAgain = new Gauge('views_added_after_again');
// The first pass's latency, printed in the summary and gated by nothing.
const burstLike = new Trend('burst_like_duration', true);
const burstView = new Trend('burst_view_duration', true);

// Any other answer than these is a failed request (http_req_failed), so its threshold says every like and every view answered.
const LIKE_ANSWERED = http.expectedStatuses(204);
const VIEW_ANSWERED = http.expectedStatuses(202);

export const options = {
  setupTimeout: '5m',
  // The watch after the second pass takes POLL_SECONDS and its reads, longer than k6's default teardownTimeout of 60 s.
  teardownTimeout: '3m',
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    // One VU per user, one iteration each, as last-copy.js's burst.
    burst: { executor: 'per-vu-iterations', exec: 'burst', vus: USERS, iterations: 1, maxDuration: '2m' },
    // One VU that reads Catalog's card between the passes: teardown() runs only after every scenario.
    count_after_burst: { executor: 'per-vu-iterations', exec: 'countAfterBurst', vus: 1, iterations: 1, maxDuration: '2m' },
    again: { executor: 'per-vu-iterations', exec: 'again', vus: USERS, iterations: 1, startTime: AGAIN_START, maxDuration: '2m' },
  },
  thresholds: {
    checks: ['rate==1'],
    'http_req_failed{name:like}': ['rate==0'],
    'http_req_failed{name:view}': ['rate==0'],
    likes_added_after_burst: [`value==${USERS}`],
    views_added_after_burst: [`value==${USERS}`],
    likes_added_after_again: [`value==${USERS}`],
    views_added_after_again: [`value==${USERS}`],
  },
};

// User i of this run. A new run makes new users: Community counts a viewer's view once in 30 minutes, so an earlier run's
// users would be repeats.
function userName(run, i) {
  return `k6-social-${run}-${i}`;
}

// The video's likes and views as Catalog's card shows them, read anonymously as a browser reads a list; null when the read
// fails, so a poll tries again.
function readCounts() {
  const res = http.get(`${BASE_URL}/api/videos?ids=${VIDEO_ID}`, { tags: { name: 'counts' }, timeout: '10s' });
  expectStatus(res, 'counts', 200);
  try {
    const card = res.status === 200 ? res.json('items').find((v) => v.id === VIDEO_ID) : null;
    return card ? { likes: card.likes, views: card.views } : null;
  } catch (e) {
    return null;
  }
}

export function setup() {
  const started = Date.now();
  const oldPolicy = getPasswordPolicy();
  setPasswordPolicy(WEAK_POLICY);
  try {
    ensureK6Client();
    const run = Date.now().toString(36);
    createUsers(Array.from({ length: USERS }, (_, i) => userName(run, i)), 50);
    const baseline = readCounts();
    if (baseline === null) {
      throw new Error(`could not read the video's counts: GET /api/videos?ids=${VIDEO_ID}`);
    }
    console.log(`setup took ${((Date.now() - started) / 1000).toFixed(1)} s; before the run: ${baseline.likes} likes, ${baseline.views} views`);
    const startAt = Date.now() + START_DELAY_MS;
    return { run, oldPolicy, baseline, startAt, againAt: startAt + AGAIN_AFTER_MS };
  } catch (e) {
    // teardown() does not run when setup() throws, so put the policy back here.
    setPasswordPolicy(oldPolicy);
    throw e;
  }
}

function waitUntil(at) {
  const wait = at - Date.now();
  if (wait > 0) {
    sleep(wait / 1000);
  }
}

// One user's pass: sign in, wait for the moment, like the video, report a view.
function pass(at, data, likeDuration, viewDuration) {
  const token = passwordToken(userName(data.run, exec.scenario.iterationInTest), BUYER_PASSWORD);
  waitUntil(at);
  const auth = { Authorization: `Bearer ${token}` };
  const like = http.put(`${BASE_URL}/api/videos/${VIDEO_ID}/reaction`, JSON.stringify({ value: 'like' }), {
    headers: { ...auth, 'Content-Type': 'application/json' },
    tags: { name: 'like' },
    responseCallback: LIKE_ANSWERED,
  });
  expectStatus(like, 'like', 204);
  const view = http.post(`${BASE_URL}/api/videos/${VIDEO_ID}/views`, null, {
    headers: auth,
    tags: { name: 'view' },
    responseCallback: VIEW_ANSWERED,
  });
  expectStatus(view, 'view', 202);
  if (likeDuration) {
    likeDuration.add(like.timings.duration);
    viewDuration.add(view.timings.duration);
  }
}

export function burst(data) {
  pass(data.startAt, data, burstLike, burstView);
}

export function again(data) {
  pass(data.againAt, data);
}

// Records how far the counts moved from the baseline (-1 when there is no read to record), and checks each moved by USERS.
function record(when, data, counts, likes, views) {
  const addedLikes = counts ? counts.likes - data.baseline.likes : -1;
  const addedViews = counts ? counts.views - data.baseline.views : -1;
  likes.add(addedLikes);
  views.add(addedViews);
  console.log(`${when}: ${addedLikes} likes and ${addedViews} views more than before the run (expected ${USERS} each)`);
  check(null, {
    [`${when}: the likes are the baseline + ${USERS}`]: () => addedLikes === USERS,
    [`${when}: the views are the baseline + ${USERS}`]: () => addedViews === USERS,
  });
}

// After the first pass: reads the card from the pass's moment until both counts reach the target, for up to POLL_SECONDS.
// It stops there, so a count past the target is recorded as it is. A failed read keeps the last good one, which has not
// reached the target (the loop stops at the first read that has), so it can only fail the run, and it shows how far the
// counts got.
export function countAfterBurst(data) {
  waitUntil(data.startAt);
  const deadline = data.startAt + POLL_SECONDS * 1000;
  let last = null;
  while (Date.now() < deadline) {
    sleep(POLL_EVERY_SECONDS);
    last = readCounts() || last;
    if (last && last.likes >= data.baseline.likes + USERS && last.views >= data.baseline.views + USERS) {
      break;
    }
  }
  record('after the first pass', data, last, likesAfterBurst, viewsAfterBurst);
}

// After the second pass: the counts must stay at the target for POLL_SECONDS; the first read that differs ends the watch.
// What is recorded is the watch's last read, not the last one that succeeded: if that read fails, it records -1 and the run
// fails, so a watch that lost sight of the card cannot pass on an older value. A failed read in between is tried again, as in
// views.sh: nothing in this run takes a like or a view back, so a count that grew during the watch is still past the target
// at its end.
export function teardown(data) {
  try {
    const deadline = Date.now() + POLL_SECONDS * 1000;
    let last = null;
    while (Date.now() < deadline) {
      sleep(POLL_EVERY_SECONDS);
      last = readCounts();
      if (last && (last.likes !== data.baseline.likes + USERS || last.views !== data.baseline.views + USERS)) {
        break;
      }
    }
    record('after the second pass', data, last, likesAfterAgain, viewsAfterAgain);
  } finally {
    setPasswordPolicy(data.oldPolicy);
  }
}

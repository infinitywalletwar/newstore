// Keycloak for the load tests: makes sure the public client `k6` exists, creates the users, and signs a user in through it.
// The client is a stand-in for the browser: a user client (the gateway, Orders, Inventory and Community accept it once
// `Auth__UserClients__1: k6` is set in compose.load.yaml) that needs no secret and no redirect. Imported by last-copy.js and
// social.js.
import http from 'k6/http';
import { check } from 'k6';

import { expectStatus } from './unexpected.js';

// The Mac's published port; Compose passes the container URL (compose.load.yaml).
const KEYCLOAK_URL = __ENV.KEYCLOAK_URL || 'http://localhost:8180';
// Local-only credentials (.claude/rules/local-stack.md). Compose passes them; there is no default.
const ADMIN_USER = __ENV.KEYCLOAK_ADMIN_USER;
const ADMIN_PASSWORD = __ENV.KEYCLOAK_ADMIN_PASSWORD;

const REALM = 'newstore';
const CLIENT_ID = 'k6';
const TOKEN_URL = `${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`;
// The whole run is about a minute, but the setup token must outlive a slow start: 30 minutes, not the realm's 5.
const ACCESS_TOKEN_LIFESPAN_SECONDS = '1800';

function audienceMapper(audience) {
  return {
    name: `audience-${audience}`,
    protocol: 'openid-connect',
    protocolMapper: 'oidc-audience-mapper',
    consentRequired: false,
    config: {
      'included.custom.audience': audience,
      'id.token.claim': 'false',
      'access.token.claim': 'true',
      'introspection.token.claim': 'true',
    },
  };
}

// A fresh admin token for each step, so a long job never depends on one token's lifetime.
export function adminToken() {
  if (!ADMIN_USER || !ADMIN_PASSWORD) {
    throw new Error('KEYCLOAK_ADMIN_USER and KEYCLOAK_ADMIN_PASSWORD are not set: pass them with -e.');
  }
  const res = http.post(`${KEYCLOAK_URL}/realms/master/protocol/openid-connect/token`, {
    grant_type: 'password',
    client_id: 'admin-cli',
    username: ADMIN_USER,
    password: ADMIN_PASSWORD,
  }, { tags: { name: 'keycloak-admin-token' } });
  expectStatus(res, 'keycloak-admin-token', 200);
  check(res, { 'admin token issued': (r) => r.status === 200 });
  return res.json('access_token');
}

// The services a k6 user's token is for: each one that takes it as a second user client (compose.load.yaml).
const AUDIENCES = ['orders', 'inventory', 'community'];

// Makes sure the client `k6` exists with every audience of AUDIENCES: public, direct access grants only. A realm that has
// the client from before Community (the Mac's stack, a realm an earlier run set up) gets each missing audience added, so a
// token issued from then on carries it.
export function ensureK6Client() {
  const headers = { Authorization: `Bearer ${adminToken()}`, 'Content-Type': 'application/json' };
  const clients = `${KEYCLOAK_URL}/admin/realms/${REALM}/clients`;
  const found = http.get(`${clients}?clientId=${CLIENT_ID}`, { headers, tags: { name: 'keycloak-find-client' } });
  expectStatus(found, 'keycloak-find-client', 200);
  check(found, { 'client lookup succeeded': (r) => r.status === 200 });
  if (found.json().length > 0) {
    addMissingAudiences(`${clients}/${found.json()[0].id}/protocol-mappers/models`, headers);
    return;
  }

  const created = http.post(clients, JSON.stringify({
    clientId: CLIENT_ID,
    protocol: 'openid-connect',
    enabled: true,
    publicClient: true,
    directAccessGrantsEnabled: true,
    standardFlowEnabled: false,
    implicitFlowEnabled: false,
    serviceAccountsEnabled: false,
    attributes: { 'access.token.lifespan': ACCESS_TOKEN_LIFESPAN_SECONDS },
    protocolMappers: AUDIENCES.map(audienceMapper),
  }), { headers, tags: { name: 'keycloak-create-client' } });
  expectStatus(created, 'keycloak-create-client', 201);
  check(created, { 'client k6 created': (r) => r.status === 201 });
}

// Adds an audience mapper for each audience of AUDIENCES the client's mappers (`models`, the admin API's list of them) lack.
// The admin API lists 201 Created and 409 Conflict for this call; a 409 is taken as the mapper being there already.
function addMissingAudiences(models, headers) {
  const mappers = http.get(models, { headers, tags: { name: 'keycloak-client-mappers' } });
  expectStatus(mappers, 'keycloak-client-mappers', 200);
  check(mappers, { 'client mappers read': (r) => r.status === 200 });
  const present = mappers.json().map((m) => m.config && m.config['included.custom.audience']);
  for (const audience of AUDIENCES.filter((a) => !present.includes(a))) {
    const added = http.post(models, JSON.stringify(audienceMapper(audience)), { headers, tags: { name: 'keycloak-add-audience' } });
    expectStatus(added, 'keycloak-add-audience', 201, 409);
    check(added, { [`audience ${audience} added`]: (r) => r.status === 201 || r.status === 409 });
  }
}

export const BUYER_PASSWORD = 'k6-buyer-password';
const USERS = `${KEYCLOAK_URL}/admin/realms/${REALM}/users`;

function adminHeaders() {
  return { Authorization: `Bearer ${adminToken()}`, 'Content-Type': 'application/json' };
}

// The realm's password policy ('' when it has none). Read before setup() weakens it, so teardown() can put it back.
export function getPasswordPolicy() {
  const res = http.get(`${KEYCLOAK_URL}/admin/realms/${REALM}`, { headers: adminHeaders(), tags: { name: 'keycloak-get-realm' } });
  expectStatus(res, 'keycloak-get-realm', 200);
  check(res, { 'realm read': (r) => r.status === 200 });
  return res.json('passwordPolicy') || '';
}

// Sends only `passwordPolicy` (Keycloak answered 204 in every run, and the old policy, empty, was restored).
export function setPasswordPolicy(policy) {
  const res = http.put(`${KEYCLOAK_URL}/admin/realms/${REALM}`, JSON.stringify({ passwordPolicy: policy }),
    { headers: adminHeaders(), tags: { name: 'keycloak-set-policy' } });
  expectStatus(res, 'keycloak-set-policy', 204);
  check(res, { 'password policy set': (r) => r.status === 204 });
}

// Creates the buyers `names` in batches of `size` parallel requests. A user that already exists (409, a second run on the
// same stack) is fine.
export function createUsers(names, size) {
  for (let i = 0; i < names.length; i += size) {
    const headers = adminHeaders();
    const batch = names.slice(i, i + size).map((name) => ['POST', USERS, JSON.stringify({
      username: name,
      email: `${name}@example.test`,
      firstName: 'K6',
      lastName: 'Buyer',
      enabled: true,
      emailVerified: true,
      credentials: [{ type: 'password', value: BUYER_PASSWORD, temporary: false }],
    }), { headers, tags: { name: 'keycloak-create-user' } }]);
    for (const res of http.batch(batch)) {
      expectStatus(res, 'keycloak-create-user', 201, 409);
      check(res, { 'buyer created': (r) => r.status === 201 || r.status === 409 });
    }
  }
}

// A user's access token, as the browser would get through the gateway. The request is tagged `login`, or `name`.
export function passwordToken(username, password, name = 'login') {
  const res = http.post(TOKEN_URL, {
    grant_type: 'password',
    client_id: CLIENT_ID,
    username,
    password,
  }, { tags: { name } });
  expectStatus(res, name, 200);
  check(res, { 'signed in': (r) => r.status === 200 });
  return res.json('access_token');
}

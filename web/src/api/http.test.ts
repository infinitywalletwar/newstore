import { describe, expect, it } from 'vitest';
import { fakeApi, json, noContent, problem } from '../test/fake-api';
import { replaceBrowserLocation } from './browser-location';
import { ApiError, http, isStatus } from './http';
import { fieldErrors, isProblem, problemTitle } from './problem';

describe('http', () => {
  it('Adds_the_csrf_header_to_api_and_auth_calls_only', async () => {
    replaceBrowserLocation({ origin: 'http://localhost:8100', pathname: '/', search: '', href: '' });
    const api = fakeApi();
    const sent = async (url: string) => {
      api.on(`GET ${url}`, json({}));
      await http.get(url);
      return api.requests.at(-1)!.headers.get('X-CSRF');
    };

    expect(await sent('/api/videos')).toBe('1');
    expect(await sent('/auth/user')).toBe('1');
    expect(await sent('http://localhost:8100/api/orders')).toBe('1');
    expect(await sent('/apiary')).toBeNull();
    expect(await sent('/index.html')).toBeNull();
    expect(await sent('http://localhost:8105/api/x')).toBeNull();
    expect(await sent('https://other.example/api/x')).toBeNull();
  });

  it('Sends_a_json_body_and_reads_the_json_answer', async () => {
    const api = fakeApi();
    api.on('POST /api/orders', json({ id: 'o1' }, 201));

    const order = await http.post<{ id: string }>('/api/orders', { editionId: 'e1' });

    expect(order).toEqual({ id: 'o1' });
    const [request] = api.calls('POST /api/orders');
    expect(request?.body).toEqual({ editionId: 'e1' });
    expect(request?.headers.get('Content-Type')).toBe('application/json');
  });

  it('A_patch_sends_its_json_body_with_the_csrf_header', async () => {
    const api = fakeApi();
    api.on('PATCH /api/editions/e1', json({ id: 'e1', price: 12 }));

    const edition = await http.patch<{ price: number }>('/api/editions/e1', { price: 12 });

    expect(edition.price).toBe(12);
    const [request] = api.calls('PATCH /api/editions/e1');
    expect(request?.body).toEqual({ price: 12 });
    expect(request?.headers.get('X-CSRF')).toBe('1');
  });

  it('A_post_without_a_body_sends_none', async () => {
    const api = fakeApi();
    api.on('POST /api/orders/o1/pay', json({ checkoutUrl: 'http://localhost:8105/checkout/1' }));

    await http.post('/api/orders/o1/pay');

    const [request] = api.calls('POST /api/orders/o1/pay');
    expect(request?.body).toBeUndefined();
    expect(request?.headers.get('Content-Type')).toBeNull();
  });

  it('An_answer_without_a_body_is_undefined', async () => {
    const api = fakeApi();
    api.on('DELETE /api/uploads/u1', noContent());

    expect(await http.delete('/api/uploads/u1')).toBeUndefined();
  });

  it('A_failed_call_throws_an_api_error_with_the_problem', async () => {
    const api = fakeApi();
    api.on('POST /api/orders', problem(409, { type: 'urn:newstore:problem:sold-out', title: 'Sold out.' }));

    const error = await http.post('/api/orders', {}).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(isStatus(error, 409)).toBe(true);
    expect((error as ApiError).problem?.type).toBe('urn:newstore:problem:sold-out');
    expect(problemTitle(error)).toBe('Sold out.');
  });

  it('A_failure_that_is_not_a_problem_gets_the_generic_title', async () => {
    const api = fakeApi();
    api.on(
      'GET /api/videos',
      new Response('<html>Bad gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }),
    );

    const error = await http.get('/api/videos').catch((e: unknown) => e);

    expect(isStatus(error, 502)).toBe(true);
    expect((error as ApiError).problem).toBeNull();
    expect(problemTitle(error)).toBe('Something went wrong. Try again.');
    expect(problemTitle(new TypeError('Failed to fetch'))).toBe('Something went wrong. Try again.');
  });

  it('Names_a_problem_by_the_slug_of_its_type', async () => {
    const api = fakeApi();
    api.on('POST /api/videos', problem(409, { type: 'urn:newstore:problem:no-channel', title: 'Open a channel.' }));

    const error = await http.post('/api/videos', {}).catch((e: unknown) => e);

    expect(isProblem(error, 'no-channel')).toBe(true);
    expect(isProblem(error, 'channel')).toBe(false);
    expect(isProblem(new TypeError('Failed to fetch'), 'no-channel')).toBe(false);
  });

  it('Reads_the_first_message_of_each_field_of_a_validation_problem', async () => {
    const api = fakeApi();
    api.on(
      'POST /api/channels',
      problem(400, {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: { name: ['name must be 1 to 80 characters.'], slug: ['slug must be 3 to 40 characters.', 'second'] },
      }),
    );

    const error = await http.post('/api/channels', {}).catch((e: unknown) => e);

    expect(fieldErrors(error)).toEqual({
      name: 'name must be 1 to 80 characters.',
      slug: 'slug must be 3 to 40 characters.',
    });
    expect(fieldErrors(new ApiError(409, { title: 'Taken.' }))).toEqual({});
    expect(fieldErrors(new TypeError('Failed to fetch'))).toEqual({});
  });

  it('Passes_the_abort_signal_on', async () => {
    const api = fakeApi();
    api.hold('GET /api/videos');
    const abort = new AbortController();

    const call = http.get('/api/videos', { signal: abort.signal }).catch((e: unknown) => e);
    abort.abort();

    expect(((await call) as Error).name).toBe('AbortError');
  });
});

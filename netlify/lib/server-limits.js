const { SUPABASE_URL, PUBLISHABLE_KEY } = require('./owner-auth.js');

function requestSignal(timeoutMs, signal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

async function consumeQuota(headers, service, signal) {
  let data;
  try {
    const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/consume_collection_quota', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE_KEY, Authorization: new Headers(headers).get('authorization'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ service_name: service }),
      signal: requestSignal(5000, signal)
    });
    if (!response.ok) throw new Error('Quota storage HTTP ' + response.status);
    data = await response.json();
    if (!data || typeof data.allowed !== 'boolean' || !Number.isInteger(data.retry_after) ||
        (data.allowed ? data.retry_after !== 0 : data.retry_after < 1)) {
      throw new Error('Invalid quota response');
    }
  } catch (err) {
    console.error('Server quota check failed:', err.message);
    const failure = new Error('Server quota checks are unavailable. Please retry and ensure the updated setup SQL has been applied.');
    failure.status = 503;
    throw failure;
  }
  if (!data.allowed) {
    const failure = new Error((service === 'ai' ? 'AI' : service === 'images' ? 'Image' : 'Discogs') +
      ' request quota reached. Retry in ' + data.retry_after + ' seconds.');
    failure.status = 429;
    failure.retryAfter = data.retry_after;
    throw failure;
  }
}

function errorResponse(err) {
  const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (Number.isInteger(err.retryAfter) && err.retryAfter > 0) headers['Retry-After'] = String(err.retryAfter);
  return {
    statusCode: err.status || (timedOut ? 504 : 502), headers,
    body: JSON.stringify({ error: timedOut ? 'Upstream request timed out. Please retry.' : String(err.message || err) })
  };
}

function upstreamErrorResponse(response, message) {
  const result = errorResponse(Object.assign(new Error(message), { status: response.status === 429 ? 429 : 502 }));
  const retryAfter = response.headers && response.headers.get('retry-after');
  if (retryAfter) result.headers['Retry-After'] = retryAfter;
  return result;
}

module.exports = { consumeQuota, requestSignal, errorResponse, upstreamErrorResponse };

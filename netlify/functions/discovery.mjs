import jobs from '../lib/discovery-jobs.mjs';
import summary from './summary.js';
import auth from '../lib/owner-auth.js';
import limits from '../lib/server-limits.js';

function json(status, body) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function handleRequest(request) {
  if (request.method !== 'POST' && request.method !== 'GET') return json(405, { error: 'Method not allowed' });
  const url = new URL(request.url);
  const source = request.headers.get('origin') || request.headers.get('referer');
  if (source) {
    let origin;
    try { origin = new URL(source).origin; } catch { return json(403, { error: 'Forbidden' }); }
    if (origin !== url.origin) return json(403, { error: 'Forbidden' });
  }
  const denied = await auth.authorizeOwner(request.headers);
  if (denied) return json(denied.status, { error: denied.error });

  if (request.method === 'GET') {
    const jobId = url.searchParams.get('job');
    if (!jobs.validJobId(jobId)) return json(400, { error: 'Invalid Discovery job ID' });
    try {
      const result = await jobs.status(jobId);
      return result ? json(200, result) : json(404, { error: 'Discovery job expired or was not found. Please discover again.' });
    } catch (err) {
      console.error('Could not read Discovery job:', err);
      return json(503, { error: 'Discovery result storage is unavailable. Please try again.' });
    }
  }

  let body;
  try { body = await request.json(); } catch { return json(400, { error: 'Bad JSON' }); }
  const usingFavourites = body && Object.prototype.hasOwnProperty.call(body, 'favourites');
  if (usingFavourites ? body.keys !== undefined || !summary.validDiscoveryFavourites(body.favourites) : !summary.validDiscoveryKeys(body && body.keys)) {
    return json(400, { error: usingFavourites ? 'Provide 1 to 5,000 valid favourite albums, with artist and title up to 1,000 characters each and 500,000 characters total.' : 'Provide one to three non-empty music clues, each up to 200 characters' });
  }
  try {
    return json(202, await jobs.start(body.keys, body.favourites, request.headers.get('authorization')));
  } catch (err) {
    console.error('Could not queue Discovery:', err);
    if (err.status) {
      const failure = limits.errorResponse(err);
      return new Response(failure.body, { status: failure.statusCode, headers: failure.headers });
    }
    return json(503, { error: 'Could not start background Discovery. Check the Netlify function logs and Blobs configuration.' });
  }
}

export default async function (request) {
  const startedAt = Date.now();
  let statusCode = 500;
  try {
    const response = await handleRequest(request);
    statusCode = response.status;
    return response;
  } finally {
    if (request.method !== 'GET' || statusCode >= 400) {
      console.info(JSON.stringify({
        event: 'netlify_function_complete',
        function: 'discovery',
        statusCode,
        durationMs: Date.now() - startedAt
      }));
    }
  }
}

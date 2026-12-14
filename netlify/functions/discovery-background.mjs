import jobs from '../lib/discovery-jobs.mjs';
import auth from '../lib/owner-auth.js';

export default async function (request) {
  if (request.method !== 'POST') {
    console.error('Background Discovery requires POST');
    return;
  }
  const denied = await auth.authorizeOwner(request.headers);
  if (denied) {
    console.error('Background Discovery authentication failed:', denied.error);
    return;
  }
  let body;
  try { body = await request.json(); } catch (err) {
    console.error('Invalid background Discovery JSON:', err);
    return;
  }
  if (!jobs.validJobId(body && body.jobId)) {
    console.error('Invalid background Discovery job ID');
    return;
  }
  const startedAt = Date.now();
  await jobs.run(body.jobId, request.headers);
  console.info(JSON.stringify({
    event: 'netlify_function_complete',
    function: 'discovery-background',
    durationMs: Date.now() - startedAt
  }));
}

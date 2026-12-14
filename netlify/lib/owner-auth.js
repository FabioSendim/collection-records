const OWNER = 'e585fe35-5450-4588-b33a-0098fbf93415';
const SUPABASE_URL = 'https://jrrhnegaokissvkrkted.supabase.co';
const PUBLISHABLE_KEY = 'sb_publishable_00u5O-4JNKSOh2J2zA9A3w_TjnwZUPE';

async function authorizeOwner(headers) {
  const authorization = new Headers(headers).get('authorization');
  if (!authorization || !/^Bearer \S+$/i.test(authorization)) {
    return { status: 401, error: 'Owner sign-in is required.' };
  }
  try {
    const response = await fetch(SUPABASE_URL + '/auth/v1/user', {
      headers: { apikey: PUBLISHABLE_KEY, Authorization: authorization },
      signal: AbortSignal.timeout(10000)
    });
    if (response.status === 401 || response.status === 403) {
      return { status: 401, error: 'Owner session expired. Sign in again.' };
    }
    if (!response.ok) throw new Error('Authentication HTTP ' + response.status);
    const user = await response.json();
    if (!user || typeof user.id !== 'string') throw new Error('Invalid authentication response');
    return user.id === OWNER ? null : { status: 403, error: 'Only the collection owner can use this service.' };
  } catch (err) {
    console.error('Owner authentication unavailable:', err);
    return { status: 503, error: 'Owner authentication is unavailable. Please retry.' };
  }
}

module.exports = { authorizeOwner, SUPABASE_URL, PUBLISHABLE_KEY };

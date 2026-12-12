import { randomBytes } from 'node:crypto';
import { adminClient, authenticatedUser, config, json, logServerError, logServerEvent, methodNotAllowed, requireGoogleConfig, requireSameOrigin, sha256, withErrors, ApiError } from '../../server/youtube.mjs';

export default { async fetch(request: Request) {
  return withErrors(async () => {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    requireSameOrigin(request);
    const user = await authenticatedUser(request);
    const { googleClientId, googleRedirectUri } = requireGoogleConfig();
    if (!config().encryptionKey) throw new ApiError(503, 'YouTube token encryption is not configured on the server.');

    const rawState = randomBytes(32).toString('base64url');
    const db = adminClient();
    const now = new Date().toISOString();
    const cleanupResults = await Promise.all([
      db.from('youtube_oauth_states').delete().lt('expires_at', now),
      db.from('youtube_oauth_pending').delete().lt('expires_at', now),
    ]);
    cleanupResults.forEach(({ error }, index) => {
      if (error) logServerError('supabase.youtube_oauth.cleanup_failed', { ownerId: user.id, cleanupTarget: index === 0 ? 'states' : 'pending' }, error);
    });
    const { error } = await db.from('youtube_oauth_states').insert({
      owner_id: user.id,
      state_hash: sha256(rawState),
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    if (error) {
      logServerError('supabase.youtube_oauth.state.create_failed', { ownerId: user.id }, error);
      throw new ApiError(503, 'Could not start YouTube authorization. Apply the YouTube OAuth migration first.');
    }

    const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorization.search = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: googleRedirectUri,
      response_type: 'code',
      scope: [
        'openid',
        'email',
        'https://www.googleapis.com/auth/youtube.upload',
        'https://www.googleapis.com/auth/youtube.readonly',
        'https://www.googleapis.com/auth/youtube.force-ssl',
      ].join(' '),
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'select_account consent',
      state: rawState,
    }).toString();
    logServerEvent('youtube.oauth.authorization.started', { ownerId: user.id });
    return json({ authorization_url: authorization.toString() });
  }, request);
} };

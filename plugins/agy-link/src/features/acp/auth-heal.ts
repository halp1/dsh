// Pre-stream ACP authentication detection. A resident `agy acp` process that
// fails to open a session with an auth error is discarded, and agy re-reads its
// own credential on the next spawn.
import { looksLikeAuthFailure } from '../../common/types.ts'

const ACP_AUTH_ERROR_RE =
  /\bauth_required\b|authentication required|invalid_grant|not logged into antigravity|silent sign-in failed/i

/** True when a pre-stream ACP JSON-RPC error indicates unauthenticated or revoked credentials. */
export function isAcpPreStreamAuthError(message: string): boolean {
  return looksLikeAuthFailure(message) || ACP_AUTH_ERROR_RE.test(message)
}

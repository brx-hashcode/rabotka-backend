/**
 * Revokes a Gmail OAuth token at Google. Needs no client id or secret: the
 * token is enough. Kept to retire the Gmail connections made before IMAP
 * (scripts/retire-gmail-mailboxes.ts, and any row left when one is removed).
 * Best effort: a token Google no longer knows is already as good as revoked.
 */
export async function revokeGoogleToken(token: string): Promise<boolean> {
  const res = await fetch(
    `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
    },
  );
  // 400 invalid_token: already revoked or expired.
  return res.ok || res.status === 400;
}

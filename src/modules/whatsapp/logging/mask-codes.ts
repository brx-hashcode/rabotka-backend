/** What a sign-in code reads as in the logs and the admin. */
export const MASKED_CODE = '••••••';

/**
 * A sign-in code (an AUTHENTICATION template's values) is a password for five
 * minutes: stored or shown as-is, anyone with admin access could read it and
 * sign in as the person. The message still carries the real code; only what
 * is logged and displayed is masked. Other templates are left as they are.
 */
export function maskCodes(
  category: string | null | undefined,
  variables: unknown,
): unknown {
  if (category !== 'AUTHENTICATION') return variables;
  if (variables === null || variables === undefined) return variables;
  // The sign-in path logs the code itself as a bare string; a template sent
  // with named variables logs an object. Either way, nothing of it is kept.
  if (typeof variables !== 'object') return MASKED_CODE;
  return Object.fromEntries(
    Object.keys(variables as Record<string, unknown>).map((k) => [
      k,
      MASKED_CODE,
    ]),
  );
}

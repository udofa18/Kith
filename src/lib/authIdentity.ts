/**
 * Identity helpers shared by verification and account settings.
 *
 * Legacy Google accounts can reach the client with a missing `auth.currentUser.email`
 * (or stale provider metadata) even though the person signed in with Google. These helpers
 * resolve the address from the provider list/profile and treat Google sign-ins as trusted.
 */

export interface AuthIdentityLike {
  email?: string | null;
  emailVerified?: boolean;
  providerData?: ReadonlyArray<{ providerId?: string | null; email?: string | null }>;
}

/** Sign-in methods whose email is trusted automatically. */
export const TRUSTED_EMAIL_PROVIDERS = new Set(['google.com', 'github.com', 'password']);

export function userProviderIds(
  user: AuthIdentityLike | null | undefined,
  extraProviders: readonly unknown[] = [],
): string[] {
  const ids = new Set<string>();
  for (const provider of user?.providerData ?? []) {
    if (typeof provider?.providerId === 'string' && provider.providerId) ids.add(provider.providerId);
  }
  for (const id of extraProviders) {
    if (typeof id === 'string' && id) ids.add(id);
  }
  return [...ids];
}

export function userIsGoogleAccount(
  user: AuthIdentityLike | null | undefined,
  extraProviders: readonly unknown[] = [],
): boolean {
  return userProviderIds(user, extraProviders).includes('google.com');
}

/** The address shown to the member: auth email, then provider email, then stored profile email. */
export function userEmailAddress(
  user: AuthIdentityLike | null | undefined,
  profileEmail?: string | null,
): string | null {
  const direct = user?.email?.trim();
  if (direct) return direct;
  for (const provider of user?.providerData ?? []) {
    const email = provider?.email?.trim();
    if (email) return email;
  }
  const fallback = profileEmail?.trim();
  return fallback || null;
}

/**
 * Whether the member's email counts as verified.
 *
 * Google accounts are always trusted, even when a legacy Auth record lost its email. GitHub
 * and email/password accounts count as verified when they carry an email address.
 */
export function userEmailIsVerified(user: AuthIdentityLike | null | undefined): boolean {
  if (!user) return false;
  if (user.emailVerified === true) return true;
  const providers = userProviderIds(user);
  if (providers.includes('google.com')) return true;
  if (!user.email) return false;
  return providers.some((provider) => TRUSTED_EMAIL_PROVIDERS.has(provider));
}

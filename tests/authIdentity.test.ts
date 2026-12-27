import { describe, expect, it } from 'vitest';
import {
  userEmailAddress,
  userEmailIsVerified,
  userIsGoogleAccount,
  userProviderIds,
} from '../src/lib/authIdentity';

describe('authIdentity', () => {
  it('collects providers from both the auth user and stored profile', () => {
    expect(
      userProviderIds(
        { providerData: [{ providerId: 'google.com' }] },
        ['github.com', 'google.com', null, 42],
      ),
    ).toEqual(['google.com', 'github.com']);
  });

  it('detects legacy Google accounts from stored providers', () => {
    expect(userIsGoogleAccount(null, ['google.com'])).toBe(true);
    expect(userIsGoogleAccount({ providerData: [] }, ['password'])).toBe(false);
  });

  it('resolves the display email from auth, provider data or profile', () => {
    expect(userEmailAddress({ email: 'a@b.com' }, 'other@b.com')).toBe('a@b.com');
    expect(userEmailAddress({ email: null, providerData: [{ providerId: 'google.com', email: 'g@gmail.com' }] })).toBe(
      'g@gmail.com',
    );
    expect(userEmailAddress({ email: null, providerData: [] }, 'stored@gmail.com')).toBe('stored@gmail.com');
    expect(userEmailAddress({ email: null, providerData: [] }, '  ')).toBeNull();
  });

  it('trusts Google accounts even when the legacy auth record lost its email', () => {
    expect(
      userEmailIsVerified({ email: null, emailVerified: false, providerData: [{ providerId: 'google.com' }] }),
    ).toBe(true);
  });

  it('trusts GitHub and email/password accounts with an email', () => {
    expect(
      userEmailIsVerified({ email: 'u@example.com', emailVerified: false, providerData: [{ providerId: 'github.com' }] }),
    ).toBe(true);
    expect(
      userEmailIsVerified({ email: 'u@example.com', emailVerified: false, providerData: [{ providerId: 'password' }] }),
    ).toBe(true);
  });

  it('does not verify a GitHub account without an email', () => {
    expect(
      userEmailIsVerified({ email: null, emailVerified: false, providerData: [{ providerId: 'github.com' }] }),
    ).toBe(false);
  });
});

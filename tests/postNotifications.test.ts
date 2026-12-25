import { describe, expect, it } from 'vitest';
import {
  isPostNotificationsOn,
  resolvePostNotificationRecipients,
} from '../src/lib/postNotifications';

describe('isPostNotificationsOn', () => {
  it('defaults to on for followers with no preference document', () => {
    expect(isPostNotificationsOn(null, true)).toBe(true);
    expect(isPostNotificationsOn({}, true)).toBe(true);
  });

  it('defaults to off for non-followers with no preference document', () => {
    expect(isPostNotificationsOn(null, false)).toBe(false);
    expect(isPostNotificationsOn({}, false)).toBe(false);
  });

  it('honours an explicit mute even when following', () => {
    expect(isPostNotificationsOn({ enabled: false }, true)).toBe(false);
  });

  it('honours an explicit subscription even when not following', () => {
    expect(isPostNotificationsOn({ enabled: true }, false)).toBe(true);
  });
});

describe('resolvePostNotificationRecipients', () => {
  it('notifies every follower by default', () => {
    expect(
      resolvePostNotificationRecipients({
        authorId: 'author',
        followerIds: ['a', 'b'],
        subscribers: [],
      }),
    ).toEqual(['a', 'b']);
  });

  it('notifies explicit subscribers who do not follow', () => {
    expect(
      resolvePostNotificationRecipients({
        authorId: 'author',
        followerIds: ['a'],
        subscribers: [{ id: 'c' }],
      }),
    ).toEqual(['a', 'c']);
  });

  it('skips followers who muted the author', () => {
    expect(
      resolvePostNotificationRecipients({
        authorId: 'author',
        followerIds: ['a', 'b'],
        subscribers: [{ id: 'b', muted: true }],
      }),
    ).toEqual(['a']);
  });

  it('deduplicates followers who are also subscribers and never notifies the author', () => {
    expect(
      resolvePostNotificationRecipients({
        authorId: 'author',
        followerIds: ['a', 'author'],
        subscribers: [{ id: 'a' }, { id: 'author' }],
      }),
    ).toEqual(['a']);
  });
});

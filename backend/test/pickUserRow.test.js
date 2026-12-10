import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickUserRow } from '../src/helpers/pickUserRow.js';
import { runCases } from './cases.js';

const admin = { user_id: 'a1', email: 'Boss@Example.com', role: 'admin' };
const older = { user_id: 'b1', email: 'dup@example.com' };
const newer = { user_id: 'b2', email: 'DUP@example.com' };
const google = { app_metadata: { provider: 'google' } };

test("A login matches by sub first, then by verified email in any case, and never by unverified metadata or a password token.", () => runCases([
  ['a sub match wins, even over an earlier email match', () => {
    assert.equal(pickUserRow([older, newer], { ...google, sub: 'b2', email: 'dup@example.com' }), newer);
  }],
  ['google login falls back to the email, case-insensitive', () => {
    assert.equal(pickUserRow([admin], { ...google, sub: 'x', email: 'boss@example.COM' }), admin);
  }],
  ['email+password token with a matching email gets no match', () => {
    assert.equal(pickUserRow([admin], { app_metadata: { provider: 'email' }, sub: 'x', email: 'boss@example.com' }), null);
    assert.equal(pickUserRow([admin], { sub: 'x', email: 'boss@example.com' }), null);
  }],
  ['user_metadata.email_verified is not trusted', () => {
    const claims = { app_metadata: { provider: 'email' }, user_metadata: { email_verified: true, provider: 'google' }, sub: 'x', email: 'boss@example.com' };
    assert.equal(pickUserRow([admin], claims), null);
  }],
]));
test("When several rows match, the oldest one wins.", () => runCases([
  ['several email matches: the first (oldest) row is picked', () => {
    assert.equal(pickUserRow([older, newer], { ...google, sub: 'x', email: 'dup@example.com' }), older);
  }],
]));

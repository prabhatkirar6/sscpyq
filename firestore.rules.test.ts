// Rules verification suite for the Dirty Dozen adversarial payloads and multi-user isolation invariants.
// Run against the Firebase Emulator Suite or inspect assertions alongside security_spec.md.

export interface RulesAssertionCase {
  id: number;
  name: string;
  actor: 'attacker_student' | 'owner_student' | 'unverified_email_spoof' | 'admin';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'ALLOW' | 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: RulesAssertionCase[] = [
  {
    id: 1,
    name: 'Cross-user GET on user_progress',
    actor: 'attacker_student',
    operation: 'get',
    path: 'user_progress/victim_uid',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-user LIST on bookmarks',
    actor: 'attacker_student',
    operation: 'list',
    path: 'bookmarks/victim_uid/items',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'UID spoofing on bookmark create',
    actor: 'attacker_student',
    operation: 'create',
    path: 'bookmarks/attacker_uid/items/CAN-PYQ-0002',
    payload: { uid: 'victim_uid', canonicalId: 'CAN-PYQ-0002' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Privilege escalation on user profile create',
    actor: 'attacker_student',
    operation: 'create',
    path: 'users/attacker_uid',
    payload: { uid: 'attacker_uid', role: 'admin', email: 'attacker@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Privilege escalation on user profile update',
    actor: 'owner_student',
    operation: 'update',
    path: 'users/owner_uid',
    payload: { role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Student tampering shared questions collection',
    actor: 'owner_student',
    operation: 'update',
    path: 'questions/CAN-PYQ-0002',
    payload: { correctAnswer: 'a' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Student creating admin content_reviews override',
    actor: 'owner_student',
    operation: 'create',
    path: 'content_reviews/CAN-PYQ-0003',
    payload: { canonicalId: 'CAN-PYQ-0003', reviewDecision: 'APPROVED_READY' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Shadow ghost field injection on bookmark',
    actor: 'owner_student',
    operation: 'create',
    path: 'bookmarks/owner_uid/items/CAN-PYQ-0002',
    payload: { uid: 'owner_uid', canonicalId: 'CAN-PYQ-0002', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Post-submit mutation on completed CBT mock test',
    actor: 'owner_student',
    operation: 'update',
    path: 'mock_attempts/owner_uid/tests/mock-1',
    payload: { score: 100 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Client-forged timestamp on study_sessions create',
    actor: 'owner_student',
    operation: 'create',
    path: 'study_sessions/owner_uid/items/sess-1',
    payload: { uid: 'owner_uid', sessionId: 'sess-1', createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'ID poisoning with invalid characters',
    actor: 'owner_student',
    operation: 'create',
    path: 'bookmarks/owner_uid/items/bad$id',
    payload: { uid: 'owner_uid', canonicalId: 'bad$id' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Unverified email spoofing as admin',
    actor: 'unverified_email_spoof',
    operation: 'create',
    path: 'content_reviews/CAN-PYQ-0003',
    payload: { canonicalId: 'CAN-PYQ-0003', reviewDecision: 'APPROVED_READY' },
    expected: 'PERMISSION_DENIED',
  },
];

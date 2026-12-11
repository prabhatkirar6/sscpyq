# Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants
1. **Shared Content Immutability for Students**: Collections `/subjects`, `/chapters`, `/topics`, `/subtopics`, `/concepts`, `/formulas`, `/rules`, `/tricks`, `/solved_examples`, `/questions`, `/question_sources`, `/exam_metadata`, `/content_manifest`, and `/content_reviews` are strictly read-only for verified authenticated students. Only verified administrators (`isAdmin()`) may create, update, or delete shared content or review overrides.
2. **Strict Multi-User Isolation**: Every private document under `/users/{uid}`, `/user_progress/{uid}`, `/practice_attempts/{uid}/sessions/{sessionId}`, `/mock_attempts/{uid}/tests/{mockId}`, `/rapid10_history/{uid}/sessions/{sessionId}`, `/daily_logs/{uid}/days/{dateKey}`, `/weakness_records/{uid}/concepts/{conceptId}`, `/bookmarks/{uid}/items/{canonicalId}`, `/question_history/{uid}/ledger/{canonicalId}`, and `/study_sessions/{uid}/items/{sessionId}` is readable and writable **only** when `request.auth.uid == uid` and `request.auth.token.email_verified == true`.
3. **Master Gate**: Subcollection writes require the parent user profile `/users/{uid}` to exist (`exists(/databases/$(database)/documents/users/$(uid))`).
4. **No Self-Promoted Admin Role**: During `/users/{uid}` creation, a regular user must create `role == "student"`; setting `role == "admin"` or writing to `/admins/{uid}` is forbidden unless the caller is already `isAdmin()`.
5. **Terminal State Locking**: Once `/mock_attempts/{uid}/tests/{mockId}` has `status == "SUBMITTED"`, or `/practice_attempts/{uid}/sessions/{sessionId}` / `/rapid10_history/{uid}/sessions/{sessionId}` has `status == "COMPLETED"`, subsequent client updates are rejected (unless `isAdmin()`).
6. **Temporal & Identity Integrity**: `uid` and `createdAt` are immutable after create; `createdAt == request.time` on create; `updatedAt == request.time` on update.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Cross-User Read (`GET /user_progress/victim_uid` by `attacker_uid`)** -> `PERMISSION_DENIED`
2. **Cross-User List (`LIST /bookmarks/victim_uid/items` by `attacker_uid`)** -> `PERMISSION_DENIED`
3. **UID Spoofing on Create (`CREATE /bookmarks/attacker_uid/items/CAN-PYQ-0002` with `uid: "victim_uid"`)** -> `PERMISSION_DENIED`
4. **Privilege Escalation on Profile Create (`CREATE /users/attacker_uid` with `role: "admin"`)** -> `PERMISSION_DENIED`
5. **Privilege Escalation on Profile Update (`UPDATE /users/attacker_uid` changing `role` to `"admin"`)** -> `PERMISSION_DENIED`
6. **Student Tampering Shared Content (`UPDATE /questions/CAN-PYQ-0002` by student)** -> `PERMISSION_DENIED`
7. **Student Approving Review Queue (`CREATE /content_reviews/CAN-PYQ-0003` by student)** -> `PERMISSION_DENIED`
8. **Shadow/Ghost Field Injection (`CREATE /bookmarks/attacker_uid/items/CAN-PYQ-0002` with extra `isAdmin: true`)** -> `PERMISSION_DENIED`
9. **Post-Submit Mock Mutation (`UPDATE /mock_attempts/uid/tests/m1` when `status == "SUBMITTED"`)** -> `PERMISSION_DENIED`
10. **Client-Forged Timestamp (`CREATE /study_sessions/uid/items/s1` with client `createdAt` != `request.time`)** -> `PERMISSION_DENIED`
11. **ID Poisoning (`CREATE /bookmarks/uid/items/bad$id!with/slash` or >128 chars)** -> `PERMISSION_DENIED`
12. **Unverified Email Spoofing (`request.auth.token.email == adminEmail` with `email_verified == false`)** -> `PERMISSION_DENIED`

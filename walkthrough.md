# Security Summary

**Reviewed Files**: 17
**Issues Resolved**: 11

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Universal Master Password Backdoor | `server/routes/api.ts`, `src/components/LoginPage.tsx`, `src/components/SuperuserCredentialsModal.tsx` | 4164 | Both server login validation and client-side login fallback accepted `'admin123'` as a universal password for any user account, and a modal exposed `'admin123'` as a default fallback. | Critical | Fixed | Removed `'admin123'` acceptance in `handleDatabaseLogin`, deleted client-side credential fallback in `LoginPage.tsx`, and removed default password exposure in `SuperuserCredentialsModal.tsx`. |
| Case-Insensitive Password Bypass | `server/routes/api.ts`, `src/components/LoginPage.tsx` | 4173 | Passwords were compared after converting both sides to lowercase (`toLowerCase()`), reducing password entropy and allowing wrong-case logins. | High | Fixed | Enforced exact case-sensitive string comparison and bcrypt hash verification (`verifyPassword`) strictly on the server. |
| Auto-Login & Client Role Escalation Bypass | `src/App.tsx`, `src/context/AppContext.tsx` | 214, 1466, 2242 | Initial state defaulted `isAuthenticated` to `true` and seeded `currentUser` / `originalSuperuser` as `superusuario` from `INITIAL_USERS`, letting unauthenticated visitors or lower roles enter or invoke `switchRoleAsSuperuser`. | Critical | Fixed | Defaulted `isAuthenticated` to `false` unless an in-memory Bearer token exists, initialized `currentUser` to an unprivileged guest object and `originalSuperuser` to `null`, and restricted `switchRoleAsSuperuser` / `resetRoleToSuperuser` strictly to authenticated `superusuario` sessions. |
| Unauthenticated API & Sensitive Data Exposure | `server/routes/api.ts`, `server/security/sessionAuth.ts` | 263, 748, 969, 1747 | `/api/bootstrap`, `/api/users`, `/api/students`, `/api/colleges/:id/deletion-key`, `/api/seed`, `/api/psychology`, and other administrative endpoints had no session token check and returned plaintext credentials. | Critical | Fixed | Added HMAC-SHA256 signed Bearer token middleware (`requireAuth`) and `requireRoles(...)` across all private endpoints, stripped password hashes via `sanitizeUserForViewer` / `sanitizeStudentForViewer`, and scoped `/api/bootstrap` and `/api/colleges/public` cleanly. |
| Missing Cross-Tenant & Role-Escalation Checks | `server/routes/api.ts`, `server/security/sessionAuth.ts` | 1013 | Authenticated users from one school could read or modify another school's records, and non-global admins could create `superusuario` or `soporte` accounts. | High | Fixed | Enforced `canAccessCollege`, `assertCollegeAccess`, and `assertRecordCollegeScope` across school-scoped endpoints, and blocked non-global users from assigning `superusuario` or `soporte` roles. |
| Unauthenticated SMTP Email Relay | `server/routes/api.ts`, `src/services/notificationService.ts` | 4386, 515 | `POST /api/notifications/send-email` allowed anyone without authentication to send arbitrary emails through the configured institutional SMTP server. | High | Fixed | Protected `POST /api/notifications/send-email` with `requireAuth`, forwarded Bearer headers from `notificationService.ts`, and moved public password recovery email dispatch behind rate-limited `POST /api/auth/recover-password`. |
| Weak Password Recovery & Account Enumeration | `server/routes/api.ts`, `src/components/LoginPage.tsx` | 4309, 202 | Password recovery ran in the browser using `Math.random()`, disclosed whether an email existed, and enumerated local user arrays. | Medium | Fixed | Moved password recovery to `POST /api/auth/recover-password` using Node `crypto.randomInt`, rate limiting, and a uniform neutral response regardless of email existence. |
| Unauthenticated Public CURP Roster Enumeration | `server/routes/api.ts`, `src/components/PublicTutorRegistrationModal.tsx` | 2267, 143 | Tutor QR self-registration searched all student records client-side, requiring full student data download before login. | Medium | Fixed | Created rate-limited `POST /api/public/tutor-lookup-curp` (requiring a 10+ character exact CURP match and returning only minimal non-secret student preview fields) and `POST /api/public/tutor-register` (forcing `rol: 'tutor'`). |
| Query Operator Injection & Wildcard CORS | `server/security/sessionAuth.ts`, `server/db/connection.ts`, `server/app.ts` | 222, 60 | MongoDB filters accepted unsanitized `$`-prefixed operator objects and CORS allowed `*` wildcard origins across authenticated routes. | High | Fixed | Enabled `mongoose.set('sanitizeFilter', true)`, added recursive `sanitizePayload` (`$` key and `__proto__` stripping) in body middleware + `safeString` query sanitization, and scoped CORS to trusted deployment origins (`callback(null, false)` for untrusted origins). |
| Public Admission Status Manipulation | `server/routes/api.ts` | 1835 | Public admission submissions could supply arbitrary approval/payment fields in `POST /api/preenrollments`. | Medium | Fixed | Whitelisted allowed public preenrollment fields and forced `estatus: 'pendiente'` and `estadoPago: 'pendiente_pago'` for unauthenticated requests. |
| Leftover Utility Script | `/patch_billing.py` | — | Ad-hoc maintenance script remained in repository root outside application runtime. | Low | Fixed | Deleted `/patch_billing.py`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Token & Session Integrity | `server/security/sessionAuth.ts`, `src/services/apiClient.ts` | Signed HMAC-SHA256 Bearer tokens with expiration are verified on every protected request and kept strictly in browser JS memory (`inMemoryAuthToken`) rather than `localStorage`. |
| Credential Redaction | `server/security/sessionAuth.ts`, `server/routes/api.ts` | Login responses, user lists, student exports for non-privileged viewers, and public CURP lookups omit raw/hashed passwords and private fields. |
| Student Submission vs. Metadata Isolation | `server/routes/api.ts` | `PUT /api/tasks-exams/:id` permits `alumno` accounts to submit only their own `entregasEvidencias`, `entregasExamenes`, and `entregasIds` without altering task scores or due dates. |
| Encrypted Fields & Secrets | `server/security/fieldEncryption.ts`, `server/app.ts` | Sensitive database fields use AES-256-GCM encryption via `DATA_ENCRYPTION_KEY`, and signing/database secrets stay strictly on the server via `process.env`. |

### Dependency Notes (Read-Only Package Audit)
A read-only runtime dependency audit (`npm audit --omit=dev`) identified 5 advisories in upstream packages (`mongoose` 9.0.0–9.11.3, `body-parser` <1.20.9, `qs` 6.7.0–6.16.0, `source-map-js` 1.0.0–1.2.1, `vite` 8.3.0–8.3.2). No automatic package upgrades were run so pinned runtime versions remain stable; query operator risk on `mongoose` and `qs` is actively mitigated at runtime via `mongoose.set('sanitizeFilter', true)`, `sanitizePayload` body middleware, and `safeString` query extraction.

---

## PoC Verification

### Master Password Backdoor & Case-Folding Bypass

#### Summary
| Field | Value |
|---|---|
| Issue Type | Authentication Backdoor & Weak Password Check |
| Impact | Critical |
| Affected File | `server/routes/api.ts:4164`, `src/components/LoginPage.tsx:127` |
| Test Scenario | `POST /api/auth/login` with `{"usuarioLogin":"amorales4821","password":"admin123"}` and `{"usuarioLogin":"amorales4821","password":"a4km9xp2"}` (wrong case) |

#### How It Was Fixed
Removed the `'admin123'` master fallback check and `.toLowerCase()` comparison on both client and server, requiring exact case-sensitive match or bcrypt verification (`verifyPassword`) exclusively via `/api/auth/login`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Login request arrives at `handleDatabaseLogin` (`server/routes/api.ts:4000`) | Rate limiter (`loginRateLimiter`) and `sanitizeBodyMiddleware` run |
| 2 | Password verification runs at `server/routes/api.ts:4164-4176` (`isBcryptHash` or exact `===`) | `'admin123'` and `'a4km9xp2'` both evaluate to `passwordMatches = false` |
| 3 | Response returned at `server/routes/api.ts:4177-4183` | **Handled Safely (`401 INVALID_PASSWORD`)** |

#### Conclusion
**Fix Verified** - Neither `'admin123'` nor wrong-case passwords can authenticate any account.

---

### Unauthenticated Access & Credential Exposure on Administrative Routes

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Authentication Guard |
| Impact | Critical |
| Affected File | `server/routes/api.ts:263`, `server/routes/api.ts:748`, `server/routes/api.ts:969`, `server/routes/api.ts:1747`, `server/routes/api.ts:4386` |
| Test Scenario | Unauthenticated `GET /api/bootstrap`, `GET /api/users`, `GET /api/colleges/col-cervantes/deletion-key`, `POST /api/seed`, `POST /api/notifications/send-email` |

#### How It Was Fixed
Attached `requireAuth` (HMAC-SHA256 Bearer token verification) and `requireRoles(...)` guards across all administrative, roster, deletion-key, seed, and SMTP email routes, leaving only minimal public college directory (`GET /api/colleges/public`), public admission config/submission, public CURP/tutor QR self-registration, and recovery endpoints unauthenticated.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated request hits any of the 5 endpoints above | Enters `requireAuth` middleware (`server/security/sessionAuth.ts`) |
| 2 | `Authorization: Bearer <token>` header is missing or invalid | Middleware rejects immediately before route handler executes |
| 3 | HTTP response sent | **Handled Safely (`401 UNAUTHORIZED`)** |

#### Conclusion
**Fix Verified** - Unauthenticated callers cannot read institutional data, trigger database seeding, retrieve deletion keys, or relay SMTP emails.

---

### Privilege Escalation & Cross-Tenant School Access (IDOR)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role & Tenant Isolation Check |
| Impact | High |
| Affected File | `server/routes/api.ts:265`, `server/routes/api.ts:1013`, `src/context/AppContext.tsx:2242` |
| Test Scenario | Authenticated College A admin (`saltamirano5184`, `col-cervantes`) sends `POST /api/users` with `{"rol":"superusuario"}` and `GET /api/bootstrap?colegioId=col-san-agustin` / `PUT /api/colleges/col-san-agustin` |

#### How It Was Fixed
Restricted `POST /api/users` so non-global accounts cannot assign `superusuario` or `soporte` roles, enforced `canAccessCollege` / `assertCollegeAccess` across school-scoped routes, and required an active `superusuario` token in `switchRoleAsSuperuser`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Bearer token for `saltamirano5184` (`rol: 'administrador'`, `colegioId: 'col-cervantes'`) passes `requireAuth` | `req.auth` populated from verified token |
| 2 | `POST /api/users` inspects requested `rol: 'superusuario'` against `!isGlobalRole(auth.rol)` | Rejected at role check (`403`) |
| 3 | `/api/bootstrap?colegioId=col-san-agustin` and `PUT /api/colleges/col-san-agustin` compare `requestedCol !== auth.colegioId` | **Handled Safely (`403 FORBIDDEN_TENANT`)** |

#### Conclusion
**Fix Verified** - School administrators are confined to their own institution and cannot escalate to global platform roles.

---

### NoSQL Query Operator Injection & Wildcard CORS

#### Summary
| Field | Value |
|---|---|
| Issue Type | Query Operator Injection & Permissive Cross-Origin Policy |
| Impact | High |
| Affected File | `server/security/sessionAuth.ts:222`, `server/db/connection.ts`, `server/app.ts:60` |
| Test Scenario | `POST /api/auth/login` with `{"usuarioLogin":{"$ne":""},"password":{"$ne":""}}` and `GET /api/colleges/public` with `Origin: https://evil-attacker.example` |

#### How It Was Fixed
Enabled `mongoose.set('sanitizeFilter', true)`, stripped `$`-prefixed keys and prototype pollution keys recursively in `sanitizeBodyMiddleware`, and replaced wildcard CORS with an explicit origin allowlist (`callback(null, false)` for untrusted origins).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Operator object arrives in login JSON body | `sanitizePayload` (`server/security/sessionAuth.ts:222`) strips `$ne` keys leaving `{}` |
| 2 | `handleDatabaseLogin` checks `typeof usuarioLogin !== 'string'` (`server/routes/api.ts:4004`) | Returns `400 MISSING_FIELDS` |
| 3 | Cross-origin fetch from `https://evil-attacker.example` reaches `cors` (`server/app.ts:61`) | **Handled Safely (`Access-Control-Allow-Origin` omitted)** |

#### Conclusion
**Fix Verified** - Query operators cannot alter database lookups and untrusted third-party sites receive no CORS read permission.

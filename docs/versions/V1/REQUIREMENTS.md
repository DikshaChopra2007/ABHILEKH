# ABHILEKH V1 — Software Requirements Specification

**Release:** V1 — Case and Document Management  
**Document:** Functional and Non-Functional Requirements  
**Version:** 1.0

---

## 1. Purpose

This document defines the functional, security, operational and non-functional requirements for ABHILEKH V1.

Every requirement has a unique identifier so it can be traced to implementation tasks and test cases.

Priority definitions:

- MUST: Required for V1 completion.
- SHOULD: Strongly recommended; include unless a documented constraint prevents it.
- COULD: Optional enhancement, not a release blocker.

## 2. Authentication and User Management

| ID | Requirement | Priority |
|---|---|---|
| AUTH-001 | The system must authenticate users through Keycloak using OIDC. | MUST |
| AUTH-002 | The backend must validate authentication tokens. | MUST |
| AUTH-003 | The system must associate authenticated identities with application user profiles. | MUST |
| AUTH-004 | Administrators must be able to activate and deactivate user accounts. | MUST |
| AUTH-005 | The system must support secure logout. | MUST |
| AUTH-006 | The backend must reject expired, invalid or improperly issued tokens. | MUST |
| AUTH-007 | The application must prevent deactivated users from accessing protected resources. | MUST |
| AUTH-008 | User profiles must contain relevant identity and department information. | MUST |
| AUTH-009 | MFA must be configurable through Keycloak. | SHOULD |

## 3. Department Management

| ID | Requirement | Priority |
|---|---|---|
| DEPT-001 | Authorized administrators must be able to create departments. | MUST |
| DEPT-002 | Authorized administrators must be able to update department information. | MUST |
| DEPT-003 | Administrators must be able to associate users with departments. | MUST |
| DEPT-004 | The system must support department administrators. | MUST |
| DEPT-005 | Department access boundaries must be enforced by the backend. | MUST |
| DEPT-006 | Deactivation of a department must not silently delete its historical case records. | MUST |

## 4. Roles and Authorization

| ID | Requirement | Priority |
|---|---|---|
| RBAC-001 | The application must support the defined initial roles. | MUST |
| RBAC-002 | Users must be associated with appropriate application roles. | MUST |
| RBAC-003 | Sensitive API operations must enforce backend authorization. | MUST |
| RBAC-004 | Case-level access must be checked before returning case information. | MUST |
| RBAC-005 | Document access must be checked independently before preview or download. | MUST |
| RBAC-006 | Unauthorized users must not be able to modify role assignments. | MUST |
| RBAC-007 | Access must be denied by default when authorization cannot be established. | MUST |
| RBAC-008 | Permission changes must generate audit events. | MUST |

## 5. Case Management

| ID | Requirement | Priority |
|---|---|---|
| CASE-001 | Authorized users must be able to create investigation cases. | MUST |
| CASE-002 | Every case must have a unique case identifier. | MUST |
| CASE-003 | The system must store case title and required metadata. | MUST |
| CASE-004 | Cases must be associated with an owning department. | MUST |
| CASE-005 | The system must record the user who created the case. | MUST |
| CASE-006 | Authorized users must be able to view case details. | MUST |
| CASE-007 | Authorized users must be able to update case metadata. | MUST |
| CASE-008 | Cases must support priority and status. | MUST |
| CASE-009 | A case must support multiple authorized members. | MUST |
| CASE-010 | Authorized users must be able to assign and remove case members. | MUST |
| CASE-011 | Assignment changes must be recorded. | MUST |
| CASE-012 | Users must only see cases they are authorized to access. | MUST |
| CASE-013 | The system must support case search, filtering, sorting and pagination. | MUST |
| CASE-014 | The system must maintain case activity history. | MUST |
| CASE-015 | Authorized users must be able to archive and reopen cases. | MUST |
| CASE-016 | Archiving must not physically delete associated documents. | MUST |
| CASE-017 | Case creation and assignment operations must be transactionally consistent. | MUST |

## 6. Document Management

| ID | Requirement | Priority |
|---|---|---|
| DOC-001 | Authorized users must be able to upload documents to an authorized case. | MUST |
| DOC-002 | Every document must have a unique identifier. | MUST |
| DOC-003 | Every document must be associated with an authorized case. | MUST |
| DOC-004 | The system must support the initial approved file formats. | MUST |
| DOC-005 | The backend must validate file size, extension, MIME type and file signature. | MUST |
| DOC-006 | Actual document binaries must be stored in MinIO. | MUST |
| DOC-007 | Document metadata must be stored in PostgreSQL. | MUST |
| DOC-008 | The system must store uploader and upload timestamp information. | MUST |
| DOC-009 | The system must support document categories. | MUST |
| DOC-010 | Authorized users must be able to view document metadata. | MUST |
| DOC-011 | Authorized users must be able to preview supported files. | MUST |
| DOC-012 | Authorized users must be able to download permitted files. | MUST |
| DOC-013 | Document listing must support filtering and pagination. | MUST |
| DOC-014 | The system must prevent unauthorized file retrieval. | MUST |
| DOC-015 | The system must maintain document version history. | MUST |
| DOC-016 | New versions must not overwrite previous original files. | MUST |
| DOC-017 | The system must identify the current version. | MUST |
| DOC-018 | Failed uploads must not leave inconsistent document metadata. | MUST |
| DOC-019 | The system should support duplicate-file detection using cryptographic checksums. | SHOULD |
| DOC-020 | The system should support antivirus scanning before making uploaded files available. | SHOULD |

## 7. Audit Logging

| ID | Requirement | Priority |
|---|---|---|
| AUD-001 | Important user and administrative actions must generate audit events. | MUST |
| AUD-002 | Audit events must identify the actor wherever possible. | MUST |
| AUD-003 | Audit events must contain timestamps. | MUST |
| AUD-004 | Audit events must identify the affected resource and action. | MUST |
| AUD-005 | Document access must be recorded. | MUST |
| AUD-006 | Failed and denied access attempts must be recorded where feasible. | MUST |
| AUD-007 | Ordinary application users must not be able to modify or delete audit events. | MUST |
| AUD-008 | Audit records must be accessible only to authorized users. | MUST |
| AUD-009 | Sensitive credentials, tokens and document contents must not be written into audit logs. | MUST |

## 8. API Requirements

| ID | Requirement | Priority |
|---|---|---|
| API-001 | The backend must expose REST APIs. | MUST |
| API-002 | APIs must validate incoming request data. | MUST |
| API-003 | APIs must use consistent response and error formats. | MUST |
| API-004 | Protected APIs must enforce authentication and authorization. | MUST |
| API-005 | Listing endpoints must support appropriate pagination. | MUST |
| API-006 | API documentation must be maintained. | MUST |
| API-007 | Sensitive errors must not expose internal implementation details. | MUST |

## 9. Non-Functional Requirements

### Security
- NFR-SEC-001: All external communication must use HTTPS in production.
- NFR-SEC-002: Sensitive stored data and document storage must be encrypted at rest.
- NFR-SEC-003: Secrets must be supplied through secure configuration.
- NFR-SEC-004: The backend must enforce least-privilege access.
- NFR-SEC-005: File access must require authorization.
- NFR-SEC-006: Security-sensitive actions must be audited.

### Performance
- NFR-PERF-001: Database queries must use appropriate indexes.
- NFR-PERF-002: Listing endpoints must avoid unbounded data retrieval.
- NFR-PERF-003: Large file uploads must be handled without loading entire files into application memory unnecessarily.
- NFR-PERF-004: The application should remain responsive under its agreed V1 test workload.

### Reliability
- NFR-REL-001: Database operations must preserve data consistency.
- NFR-REL-002: Upload failures must be handled without leaving orphaned or inconsistent records.
- NFR-REL-003: File storage and database failures must be handled predictably.
- NFR-REL-004: Backups and recovery procedures must be documented.

### Maintainability
- NFR-MAINT-001: Backend modules must have clear responsibilities.
- NFR-MAINT-002: TypeScript strict mode should be enabled.
- NFR-MAINT-003: Database changes must use versioned migrations.
- NFR-MAINT-004: Core functionality must have automated tests.
- NFR-MAINT-005: Configuration must be environment-specific.

### Usability
- NFR-UX-001: The interface must be responsive.
- NFR-UX-002: Forms must provide understandable validation errors.
- NFR-UX-003: The application must provide loading, empty and error states.
- NFR-UX-004: The interface must provide clear feedback for important operations.

## 10. Acceptance Criteria

### Authentication
- Valid users can authenticate.
- Invalid or expired tokens are rejected.
- Deactivated users cannot access protected resources.
- Unauthorized API requests are rejected.

### Department and User Management
- Authorized administrators can manage permitted users and departments.
- Unauthorized users cannot perform administrative operations.
- Department boundaries are enforced.

### Case Management
- Authorized users can create cases.
- Unique identifiers are enforced.
- Case membership and assignment work correctly.
- Users cannot access cases outside their permissions.
- Case history is maintained.

### Document Management
- Supported files can be uploaded.
- Invalid files are rejected.
- Files are stored in MinIO.
- Metadata is saved in PostgreSQL.
- Unauthorized document retrieval is blocked.
- New versions preserve previous versions.
- Failed uploads do not leave inconsistent state.

### Audit Logging
- Required operations generate audit events.
- Audit records contain appropriate actor, action, resource and timestamp information.
- Ordinary users cannot alter audit records.

## 11. Requirement Traceability

Each requirement ID must be traceable to:

1. Its implementation module.
2. Relevant API endpoint or database behavior.
3. One or more automated tests.
4. Its acceptance result.

Maintain a requirement-to-test mapping as implementation progresses.

## 12. Release Acceptance

V1 cannot be declared complete merely because the application starts.

All MUST requirements must be implemented and verified, critical security tests must pass, and unresolved high-severity defects must be addressed or explicitly documented and accepted before release.
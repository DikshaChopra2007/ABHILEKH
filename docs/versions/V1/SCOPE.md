# ABHILEKH V1 — Scope Definition

**Release:** V1  
**Name:** Case and Document Management  
**Status:** Initial Scope Baseline

---

## 1. Purpose

V1 establishes the foundational application for managing investigation cases, departments, users, and associated documents.

All V1 modules must operate as parts of one integrated application.

## 2. In-Scope Modules

### Module 1 — Authentication and Identity

**Included:**
- Keycloak integration.
- OpenID Connect authentication.
- Login and logout.
- User identity mapping.
- User profiles.
- Account activation and deactivation.
- Session and token validation.
- Backend authentication guards.

**Not included:**
- Custom password-management infrastructure.
- Advanced enterprise identity federation.
- Multiple independent identity providers.

### Module 2 — User and Department Management

**Included:**
- Create and manage user profiles.
- Create and manage departments.
- Assign users to departments.
- Associate users with application roles.
- Activate and deactivate accounts.
- Department administrator functionality.
- Restrict department-level access.

**Not included:**
- Automated integration with government employee databases.
- External organizational provisioning systems.

### Module 3 — Role and Permission Foundation

**Included:**
- Initial application roles.
- Role assignment.
- Department-level access.
- Case-level membership and access.
- Backend authorization guards.
- Permission checks for sensitive operations.
- Deny-by-default access.

**Not included:**
- A fully configurable enterprise policy engine.
- Advanced attribute-based authorization platform.

### Module 4 — Case Management

**Included:**
- Create investigation cases.
- Generate unique case references.
- View case lists.
- View detailed case information.
- Edit case metadata.
- Assign investigating officers.
- Add and remove case members.
- Set priority.
- Manage case status.
- Maintain case activity history.
- Archive and reopen cases with authorization.
- Filter, search, sort and paginate cases.
- Associate documents with cases.

**Suggested case information:**
- Case reference number.
- Case title.
- Description.
- Case category.
- Department.
- Investigating officer.
- Case members.
- Priority.
- Status.
- Creation date.
- Last updated date.
- Created-by user.

**Not included:**
- AI-generated investigation timelines.
- Relationship graphs.
- Automated case intelligence.
- Predictive analytics.

### Module 5 — Secure Document Vault

**Included:**
- Upload documents.
- Support PDF, DOC, DOCX, JPEG, PNG initially.
- Validate file size, extension, MIME type and file signature.
- Store actual files in MinIO.
- Store metadata in PostgreSQL.
- Generate unique document identifiers.
- Associate documents with cases.
- Assign document categories.
- Store original filename and uploader information.
- Preview supported documents securely.
- Authorized document downloads.
- Search, filter and paginate documents.
- Create new document versions.
- Preserve original uploaded versions.
- Record document access events.

**Initial document categories:**
- FIR.
- Investigation Report.
- Witness Statement.
- Forensic Report.
- Charge Sheet.
- Court Order.
- Legal Notice.
- Evidence Record.
- Other.

Categories must be configurable or extensible without requiring structural database redesign.

**Not included:**
- OCR.
- AI document classification.
- Semantic search.
- AI summarization.
- Blockchain verification.
- Automatic contradiction detection.

### Module 6 — Audit Logging

**Included:**
- Login and logout events where available.
- Case creation.
- Case modification.
- Case assignment changes.
- Document uploads.
- Document previews and downloads.
- Document version creation.
- Permission changes.
- Administrative operations.
- Failed and denied access attempts.

Audit records should include, where applicable:
- Actor.
- Action.
- Resource type.
- Resource identifier.
- Timestamp.
- Outcome.
- Relevant contextual metadata.

Ordinary application users must not be able to edit or delete audit records.

**Not included:**
- Blockchain-backed audit verification.
- Independent external compliance monitoring.
- Advanced forensic log analytics.

## 3. Initial User Roles

| Role | Intended responsibility |
|---|---|
| Super Admin | Platform-wide administration |
| Department Admin | Department administration |
| Investigating Officer | Case creation and management |
| Police Officer | Assigned case access |
| Forensic Expert | Authorized forensic document access |
| Prosecutor | Authorized case-document review |
| Court Authority | Access to explicitly shared records |
| Auditor | Authorized audit review |

Actual permissions must be explicitly defined in the authorization matrix.

No role should automatically receive unrestricted access to all cases.

## 4. Core V1 User Workflows

### Workflow A — User Access
1. Administrator provisions a user.
2. User identity is established in Keycloak.
3. Application profile is associated with the identity.
4. Department and role are assigned.
5. User authenticates.
6. Backend validates identity and authorization.

### Workflow B — Create a Case
1. Authorized officer signs in.
2. Officer opens the case management module.
3. Officer creates a case.
4. System validates required information.
5. System generates a unique case reference.
6. Case is stored in PostgreSQL.
7. Case creation is recorded in audit history.

### Workflow C — Assign Case Members
1. Authorized user opens a case.
2. User selects eligible department members.
3. User assigns appropriate case responsibilities.
4. Backend validates assignment permissions.
5. Membership is saved.
6. Assignment activity is recorded.

### Workflow D — Upload a Document
1. Authorized user opens a case.
2. User selects a document.
3. Backend validates the file.
4. Backend checks case access.
5. File is uploaded to MinIO.
6. Document metadata and storage reference are saved in PostgreSQL.
7. An audit event is generated.
8. Document appears in the case workspace.

### Workflow E — Retrieve a Document
1. User requests a document.
2. Backend validates authentication.
3. Backend verifies case and document permissions.
4. Backend retrieves the file securely from MinIO.
5. Authorized preview or download is provided.
6. Access is recorded in the audit trail.

### Workflow F — Create a New Document Version
1. Authorized user selects an existing document.
2. User uploads a replacement or revised version.
3. Backend validates permissions and file.
4. A new version record is created.
5. Previous versions remain preserved.
6. The new version becomes the current version.
7. The operation is recorded.

## 5. Out-of-Scope Features

The following must not be implemented as part of V1:

| Feature | Planned release |
|---|---|
| Hyperledger Fabric | V2 |
| Blockchain integrity verification | V2 |
| Advanced encryption and integrity enhancements | V2 |
| AI OCR and classification | V3 |
| AI document summarization | V3 |
| Semantic search | V3 |
| RAG investigation copilot | V4 |
| Contradiction detection | V4 |
| Investigation relationship graphs | V4 |
| Real-time collaboration | V5 |
| Legal hold | V6 |
| Advanced interdepartmental integration | V7 |
| Litigation handover automation | V7 |

Basic security, access control, secure storage and audit logging are mandatory in V1. Deferring advanced security features does not mean deferring foundational security.

## 6. V1 Non-Functional Requirements

- Secure authentication and authorization.
- Responsive user interface.
- Consistent API error handling.
- Input validation.
- Secure file storage.
- Reliable database transactions.
- Appropriate indexes and pagination.
- Maintainable module boundaries.
- Configurable environment variables.
- Structured logging.
- Automated testing.
- Backup and recovery procedures.
- No hardcoded secrets.

## 7. Scope Change Policy

Any additional feature must be evaluated against:
- User value.
- Security implications.
- Development complexity.
- Database impact.
- Architecture impact.
- Testing requirements.
- V1 delivery impact.

Do not expand V1 without an explicit decision.

## 8. V1 Definition of Complete

V1 is complete when the user access, department, case, document, versioning and audit workflows work together reliably and pass the agreed security, integration and end-to-end tests.
# ABHILEKH V1 — Implementation Plan

**Release:** V1 — Case and Document Management  
**Development Approach:** Backend-first, modular monolith  
**Status:** Planned

---

## 1. Development Strategy

V1 will be developed incrementally, following a database-first and backend-first approach.

The backend will be implemented and tested before frontend development begins.

The application must remain runnable throughout development.

We will not generate the entire application in one operation.

Each module must be implemented, tested, reviewed and stabilized before moving to dependent modules.

## 2. Proposed Project Structure

The final structure will be approved in the architecture documentation before implementation.

Initial direction:

```text
ABHILEKH/
│
├── frontend/
│   └── Next.js application
│
├── backend/
│   └── NestJS application
│
├── docs/
│   ├── product/
│   │   └── PRD.md
│   │
│   ├── architecture/
│   │   ├── SYSTEM_ARCHITECTURE.md
│   │   ├── DATABASE_SCHEMA.md
│   │   ├── ER_DIAGRAM.md
│   │   └── API_DESIGN.md
│   │
│   ├── versions/
│   │   └── V1/
│   │       ├── SCOPE.md
│   │       ├── REQUIREMENTS.md
│   │       └── IMPLEMENTATION_PLAN.md
│   │
│   └── security/
│       └── SECURITY_DESIGN.md
│
├── docker-compose.yml
├── CLAUDE.md
├── AGENTS.md
└── README.md
```

## 3. Phase 1 — Requirements and Architecture

### Objectives
Finalize the technical foundation before writing application code.

### Tasks
- Review PRD.
- Finalize V1 scope.
- Review functional requirements.
- Design system architecture.
- Decide backend module boundaries.
- Define authentication architecture.
- Define authorization strategy.
- Define file-storage architecture.
- Define API conventions.
- Define environment configuration.
- Define error-handling and logging conventions.

### Deliverables
- SYSTEM_ARCHITECTURE.md
- TECH_STACK.md
- SECURITY_DESIGN.md
- API_DESIGN.md

### Completion Criteria
Architecture and security decisions are documented and approved.

No application implementation begins until this phase is complete.

## 4. Phase 2 — Database Design

### Objectives
Design a complete and reliable PostgreSQL database for V1.

### Tasks

Identify entities and relationships for:

**Identity and organization**
- Users
- Departments
- Roles
- User roles
- Department memberships

**Case management**
- Cases
- Case members
- Case assignments
- Case events

**Document management**
- Document categories
- Documents
- Document versions
- Document access logs

**Auditing**
- Audit logs

For each table, define:
- Table name.
- Column names.
- Data types.
- Primary keys.
- Foreign keys.
- Unique constraints.
- Nullability.
- Default values.
- Indexes.
- Relationships.
- Deletion and archival behavior.

Also define:
- UUID strategy.
- Timestamp conventions.
- Case identifier generation.
- Document identifier generation.
- Version numbering.
- Data integrity constraints.
- Database access patterns.

### Deliverables
- DATABASE_SCHEMA.md
- ER_DIAGRAM.md
- Approved table definitions.

### Completion Criteria
All V1 entities, relationships, constraints and important access patterns are reviewed and approved.

## 5. Phase 3 — Development Environment and Infrastructure

### Objectives
Prepare the local development environment.

### Tasks
- Configure Node.js and package manager.
- Configure PostgreSQL.
- Configure Prisma.
- Configure MinIO.
- Configure Redis.
- Configure Keycloak.
- Configure Docker Compose.
- Configure environment variables.
- Configure backend and frontend development commands.
- Configure health checks.
- Prepare `.env.example`.
- Prepare `.gitignore`.

### Deliverables
- Reproducible development environment.
- Docker Compose configuration.
- Environment configuration documentation.
- Database connectivity verification.
- Storage connectivity verification.

### Completion Criteria
All required infrastructure services start successfully and can communicate with the backend environment.

## 6. Phase 4 — NestJS Backend Foundation

### Objectives
Establish the main backend application.

### Tasks
- Create NestJS project.
- Configure TypeScript strict mode.
- Establish module structure.
- Configure Prisma service.
- Configure database connection.
- Implement configuration management.
- Implement structured logging.
- Implement global exception handling.
- Implement request validation.
- Configure CORS appropriately.
- Configure API versioning.
- Configure Swagger documentation.
- Implement health-check endpoint.

### Deliverables
- Working NestJS application.
- Database connectivity.
- Standard API response and error handling.
- Initial automated tests.

### Completion Criteria
The backend starts reliably and its health endpoint and database connection tests pass.

## 7. Phase 5 — Authentication and User Management

### Objectives
Implement secure identity integration and application user management.

### Tasks
- Configure Keycloak realm.
- Configure application client.
- Configure OpenID Connect.
- Implement backend token validation.
- Implement authentication guards.
- Implement user identity mapping.
- Implement user profile management.
- Implement account activation and deactivation.
- Implement logout/session handling as appropriate.
- Implement user administration APIs.

### Deliverables
- Authentication module.
- User management module.
- Keycloak integration.
- Authentication tests.

### Completion Criteria
Valid users can authenticate and invalid, expired or unauthorized identities cannot access protected endpoints.

**Note (D-19, approved with scope condition 2026-12-06; recorded 2026-12-07):** Phase 5 delivered "user profile management", "account activation and deactivation" and "user administration" as services and an operator CLI. Their **HTTP API moves to Phase 6**, because it needs the Phase 6 permission guard; it is included there only where this plan requires it and within the approved authorization boundaries.

## 8. Phase 6 — Department and Authorization Management

### Objectives
Establish department and permission foundations.

### Tasks
- Implement department management.
- Implement department memberships.
- Implement application role assignments.
- Define the role-permission matrix.
- Implement backend authorization guards.
- Implement department-level access checks.
- Implement case-level authorization foundations.
- Implement administrative restrictions.

### Deliverables
- Department module.
- Authorization module.
- Role and permission documentation.
- Authorization test suite.

### Completion Criteria
Users cannot access administrative operations, departments or protected resources without the required permissions.

**Phase 6 decisions (product owner, 2026-12-06 and 2026-12-07; recorded 2026-12-07).** Detail: `design/PHASE_6_FINAL_DESIGN_PROPOSAL.md` §0–§0e and §12.
- **Define the `AUDITOR` platform role and the audit-reading permission (`audit:read`)** in Phase 6 (Q-15). Only `AUDITOR` reads audit records; the audit-reading API is built in Phase 9.
- **Schema-design review gate before migrations** (D-13 conditions C13-11, C13-12): met by the approved M0b schema design. Migrations are tested only on the isolated Phase 6 test server; the development database is migrated only with separate approval.
- **User-administration HTTP API** moved here from Phase 5 (D-19).
- **"Case-level authorization foundations"** means reusable, unit-tested code only (case-role matrix, eligibility function, policy interfaces); case tables and case functionality stay in Phase 7 (D-11).
- **Not in Phase 6:** MFA synchronisation and the conditional OTP flow move to a **separate security milestone SEC-MFA** (D-9); category management moves to Phases 7 and 8 (D-16).
- **Implementation plan (C13-12) approved 2026-12-07:** milestones M0–M8 in order, a review stop after each, isolated test environment only, no commit or push without explicit approval.

## 9. Phase 7 — Case Management Backend

### Objectives
Implement complete case management functionality.

### Tasks
- Implement case creation.
- Generate unique case references.
- Implement case listing.
- Implement case details.
- Implement case updates.
- Implement case status and priority.
- Implement case assignment.
- Implement case membership.
- Implement case activity history.
- Implement archival and reopening.
- Implement search, filtering, sorting and pagination.
- Implement authorization for every case operation.

### Deliverables
- Case management module.
- Case APIs.
- Database migrations.
- Unit and integration tests.

### Completion Criteria
Authorized users can manage cases and assignments while unauthorized access and modifications are blocked.

## 10. Phase 8 — Document Storage and Management Backend

### Objectives
Implement secure document storage and retrieval.

### Tasks

**Storage**
- Configure MinIO buckets.
- Configure access credentials securely.
- Define storage key conventions.
- Implement file upload service.
- Implement secure retrieval.
- Implement file deletion restrictions.

**Validation**
- Validate file extensions.
- Validate MIME types.
- Validate file signatures.
- Enforce file size limits.
- Reject unsupported or invalid files.
- Handle failed uploads.

**Document management**
- Generate document identifiers.
- Implement document metadata.
- Implement document categories.
- Associate documents with cases.
- Implement document listing.
- Implement secure preview.
- Implement authorized downloads.
- Implement filtering and pagination.

**Versioning**
- Implement document versions.
- Preserve previous versions.
- Identify current versions.
- Record version uploader and timestamps.
- Prevent accidental overwriting of originals.

### Deliverables
- Document management module.
- MinIO integration.
- Document APIs.
- Version management.
- File security tests.

### Completion Criteria
Documents can be uploaded, securely stored, retrieved and versioned without unauthorized access or loss of original files.

## 11. Phase 9 — Audit Logging

### Objectives
Establish traceability for sensitive operations.

### Tasks
- Implement audit event structure.
- Record authentication-related events.
- Record case activities.
- Record document activities.
- Record administrative actions.
- Record denied access attempts.
- Restrict audit access. **(Q-15, approved 2026-12-06: the audit-reading API is restricted to users holding the platform-level `AUDITOR` role; Super Admins and Department Admins get no audit reading through their roles.)**
- Prevent ordinary users from modifying or deleting audit events.
- Implement audit search and filtering.

### Deliverables
- Audit module.
- Audit APIs.
- Audit tests.

### Completion Criteria
Required operations generate appropriate audit records and unauthorized audit modification is prevented.

## 12. Phase 10 — Backend Integration and Stabilization

### Objectives
Verify that the backend modules work together.

### Tasks
- Test authentication and authorization integration.
- Test department and user management.
- Test case creation and assignment.
- Test document upload and retrieval.
- Test document versioning.
- Test audit generation.
- Test database transaction behavior.
- Test error handling.
- Test unauthorized access.
- Test invalid input.
- Test failed file uploads.
- Test database and storage failures.
- Review API documentation.
- Fix identified defects.

### Deliverables
- Stable V1 backend.
- API documentation.
- Automated test results.
- Backend release candidate.

### Completion Criteria
All MUST backend requirements pass their corresponding tests.

## 13. Phase 11 — Frontend Foundation

### Objectives
Create the Next.js frontend after backend contracts are sufficiently stable.

### Tasks
- Configure Next.js and TypeScript.
- Configure Tailwind CSS.
- Configure Shadcn UI.
- Establish design tokens.
- Establish typography and spacing.
- Create reusable UI components.
- Configure API communication.
- Implement authentication flow.
- Configure protected routes.
- Implement error and loading states.
- Implement responsive layout.

### Deliverables
- Frontend foundation.
- Design system.
- API integration foundation.

## 14. Phase 12 — Frontend Module Development

Implement the user interface for:

1. Login and authentication.
2. Main dashboard.
3. User management.
4. Department management.
5. Case listing.
6. Case creation.
7. Case details.
8. Case members and assignments.
9. Document vault.
10. Document upload.
11. Document preview and download.
12. Document version history.
13. Audit log interface.

All frontend operations must use the approved backend APIs.

Frontend permission checks are for user experience only; backend authorization remains authoritative.

## 15. Phase 13 — Frontend and Backend Integration

### Tasks
- Integrate authentication.
- Integrate user and department management.
- Integrate case management.
- Integrate document operations.
- Integrate version history.
- Integrate audit records.
- Verify error handling.
- Verify authorization-dependent UI states.
- Test complete user workflows.

### Completion Criteria
All major V1 user journeys work through the actual frontend and backend.

## 16. Phase 14 — End-to-End Testing and V1 Release

### Tasks
- Run complete test suite.
- Run end-to-end workflows.
- Test multiple user roles.
- Test multiple departments.
- Test unauthorized case access.
- Test unauthorized document access.
- Test invalid uploads.
- Test version preservation.
- Test concurrent operations where relevant.
- Test backup and recovery procedures.
- Perform security review.
- Fix critical defects.
- Review documentation.
- Prepare release notes.

### Deliverables
- V1 release candidate.
- Test report.
- Known limitations.
- Updated documentation.
- Versioned release tag.

### Completion Criteria
All V1 MUST requirements are implemented, critical tests pass, and no unresolved critical security or data-integrity defects remain.

## 17. Development Rules

- Implement one module at a time.
- Do not skip architecture or database approval.
- Do not begin frontend implementation prematurely.
- Do not add future-version features without approval.
- Do not use placeholder functionality for completed features.
- Do not bypass authorization for demonstration purposes.
- Do not use real confidential investigation data during development.
- Use database migrations.
- Test every important operation.
- Keep documentation synchronized with code.
- Review architectural changes before implementation.

## 18. Version Control Strategy

Use Git to maintain the development history.

Suggested release tags:

- `v1.0.0` — Initial V1 release.
- `v1.1.0` — Backward-compatible V1 enhancements.
- `v2.0.0` — V2 release.

Use feature branches for substantial changes and maintain a stable main branch.

## 19. V1 Final Deliverables

At the end of V1, ABHILEKH must contain:

1. A functioning Next.js frontend.
2. A functioning NestJS backend.
3. PostgreSQL database and Prisma migrations.
4. Keycloak authentication integration.
5. User and department management.
6. Role and case-level authorization.
7. Case management.
8. MinIO document storage.
9. Document metadata and version management.
10. Secure document retrieval.
11. Audit logging.
12. Automated tests.
13. API documentation.
14. Development and deployment documentation.

## 20. Definition of V1 Success

V1 is successful when an authorized user can authenticate, enter their permitted workspace, create and manage a case, assign authorized members, upload associated documents, retrieve and version those documents, and review relevant activity history.

The complete workflow must function reliably, securely and consistently.

V1 is the foundation upon which all subsequent ABHILEKH releases will be built.
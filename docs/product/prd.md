# ABHILEKH (अभिलेख)
# MASTER PRODUCT REQUIREMENTS DOCUMENT

**Product Name:** ABHILEKH  
**Product Category:** Digital Investigation Management | LegalTech | Cybersecurity | Artificial Intelligence  
**Document Type:** Master Product Requirements Document  
**Document Version:** 1.0  
**Product Release Strategy:** V1–V7  
**Status:** Product Baseline

---

# 1. PRODUCT OVERVIEW

## 1.1 Introduction

ABHILEKH (अभिलेख) is a secure, AI-powered digital investigation and evidence management platform designed to modernize the management of investigation cases, legal documents, digital evidence, and associated workflows.

The platform aims to provide a centralized, case-centric environment where authorized personnel can create and manage investigations, securely store and retrieve documents, maintain document integrity, analyze information across records, collaborate across departments, and manage legal workflows.

ABHILEKH combines secure digital document management, identity and access control, blockchain-backed document integrity, artificial intelligence, investigation intelligence, and interdepartmental collaboration into a unified platform.

The platform is designed to evolve through seven cumulative releases, beginning with foundational case and document management and progressing toward an intelligent, integrated investigation and legal workflow ecosystem.

## 1.2 Problem Statement

Investigation-related information is often distributed across physical records, individual computers, shared folders, email attachments, and disconnected departmental systems.

This creates several operational and security challenges:

- Fragmented investigation records.
- Difficulty locating relevant documents.
- Inconsistent document organization.
- Limited visibility into document ownership and access.
- Difficulty tracking document versions.
- Risk of unauthorized document modification or deletion.
- Limited traceability of user activities.
- Difficulty coordinating information across departments.
- Time-consuming manual document review.
- Difficulty identifying relationships across multiple investigation records.
- Lack of centralized investigation intelligence.
- Inefficient preparation of legal documentation and evidence packages.

ABHILEKH aims to address these challenges through a centralized, secure, intelligent, and traceable digital platform.

## 1.3 Product Vision

To build a unified digital ecosystem that connects investigation records, digital evidence, authorized departments, and legal workflows through secure document management and intelligent information processing.

## 1.4 Product Mission

To improve the organization, accessibility, integrity, traceability, and analysis of investigation-related information while preserving the confidentiality and reliability of original records.

## 1.5 Product Objectives

ABHILEKH aims to:

1. Centralize investigation cases and associated documents.
2. Provide secure and controlled document storage.
3. Maintain document versions and preserve original records.
4. Establish strong identity and access management.
5. Provide traceable and tamper-evident activity records.
6. Verify document integrity using cryptographic techniques and permissioned blockchain.
7. Automate document processing and information extraction using AI.
8. Enable intelligent search across authorized investigation records.
9. Assist investigators with cross-document analysis.
10. Visualize relationships between people, events, locations, and documents.
11. Enable secure collaboration between authorized users and departments.
12. Support legal preservation and structured evidence handover.
13. Establish an extensible foundation for enterprise-level deployment.

---

# 2. TARGET USERS AND STAKEHOLDERS

ABHILEKH is designed for authorized participants in investigation and legal workflows.

## 2.1 Primary User Roles

### Super Administrator
- Manage the overall platform.
- Manage departments and administrative accounts.
- Configure platform-level settings.
- Monitor platform activity.
- Manage global access policies.

### Department Administrator
- Manage users within an authorized department.
- Manage department memberships.
- Assign department-level roles.
- Monitor department activity.
- Manage department resources.

### Investigating Officer
- Create and manage investigation cases.
- Assign officers.
- Upload and organize documents.
- Review evidence-related records.
- Use investigation intelligence tools.
- Coordinate case-related activities.

### Police Officer
- Access assigned investigation cases.
- Upload authorized records.
- Review permitted documents.
- Participate in case workflows.

### Forensic Expert
- Access authorized forensic records.
- Upload forensic reports.
- Review relevant evidence-related documents.
- Participate in authorized investigation workflows.

### Prosecutor
- Access authorized investigation records.
- Review case documentation.
- Participate in legal handover and review workflows.

### Court Authority
- Access explicitly shared and authorized case records.
- Review relevant legal documents.
- Access approved evidence packages.

### Auditor
- Review authorized audit records.
- Monitor important activities.
- Review access and operational history.

Actual permissions must be enforced through backend authorization policies. A user's role alone must not automatically grant unrestricted access to every case or document.

## 2.2 Other Stakeholders

- Law enforcement organizations.
- Investigation departments.
- Forensic laboratories.
- Prosecution departments.
- Courts and legal authorities.
- Government technology administrators.
- Information security and compliance teams.

---

# 3. COMPLETE PRODUCT MODULES

The following sections define the complete functional vision of ABHILEKH.

The modules are assigned to their planned release versions. Foundational security capabilities are required from V1 even when their advanced implementations are planned for V2.

# MODULE 1 — CASE MANAGEMENT

**Category:** Core Module  
**Primary Release:** V1

The central workspace where investigations are created, organized, assigned, and managed.

### Functional Capabilities

#### Case Creation and Identification
- Create a new investigation or case.
- Generate a unique Case ID automatically.
- Add case title and description.
- Select case type and category.
- Record case creation date.
- Set investigation deadlines.
- Assign case priority.
- Assign an owning department.

#### Case Assignment
- Assign an investigating officer.
- Assign multiple officers.
- Assign participating departments.
- Add and remove case members.
- Maintain assignment history.
- Manage case responsibilities.

#### Case Status and Lifecycle
- Set case status.
- Support New, Under Investigation, Under Review, Pending, and Closed statuses.
- Update case status.
- Archive completed cases.
- Reopen cases with appropriate authorization.
- Maintain case lifecycle history.

#### Case Information and Monitoring
- View complete case details.
- View associated documents.
- View associated evidence records.
- View assigned personnel and departments.
- Add case-related notes.
- View case activity history.
- View chronological case timelines.
- View important case dates and deadlines.

### Planned Enhancements
- AI-generated investigation timelines.
- Cross-document case analysis.
- Investigation relationship graphs.
- Automated workflow tracking.
- Case intelligence dashboards.

---

# MODULE 2 — SECURE DIGITAL DOCUMENT VAULT

**Category:** Core Module  
**Primary Release:** V1  
**Advanced Enhancements:** V3, V5 and V6

A centralized repository for investigation and legal documents.

## 2.1 Document Upload

- Upload PDF documents.
- Upload DOC and DOCX documents.
- Upload JPG, JPEG and PNG images.
- Upload audio files.
- Upload video files.
- Support multiple document uploads.
- Support large and resumable uploads where appropriate.
- Validate file formats.
- Validate file sizes.
- Scan uploads for malware.
- Associate documents with Case IDs.

## 2.2 Document Identification and Classification

- Generate a unique Document ID.
- Support manual document classification.
- Automatically identify document types in later AI releases.
- Classify FIRs.
- Classify charge sheets.
- Classify witness statements.
- Classify forensic reports.
- Classify investigation reports.
- Classify court filings.
- Classify evidence records.
- Classify legal notices and judgments.
- Store document metadata.
- Record upload date and time.
- Record uploader identity.
- Associate documents with relevant investigations.

## 2.3 Document Management

- View documents.
- Preview documents.
- Download documents with authorization.
- Search documents.
- Filter documents by type.
- Filter documents by case.
- Filter documents by upload date.
- Filter documents by uploader.
- Maintain document versions.
- Preserve original uploaded files.
- Archive documents.
- Manage document retention.
- Prevent unauthorized deletion.
- Track document access history.

## 2.4 Storage Architecture

- Store actual files in encrypted object storage.
- Do not store document binaries directly inside PostgreSQL.
- Store document metadata in PostgreSQL.
- Store cryptographic hashes and storage references.
- Store document ownership and permissions.
- Implement secure document retrieval.
- Implement encrypted backups.
- Implement recovery mechanisms.

---

# MODULE 3 — BLOCKCHAIN-BASED DOCUMENT INTEGRITY

**Category:** Cybersecurity and Evidence Integrity  
**Primary Release:** V2

Technology direction: Hyperledger Fabric and SHA-256.

The objective is to establish verifiable records of document integrity.

## 3.1 Document Hashing

- Calculate SHA-256 hashes when documents are uploaded.
- Generate unique integrity records.
- Associate hashes with Document IDs.
- Record upload timestamps.
- Record uploader or organizational references.
- Preserve original documents.
- Generate new hashes for document versions.

## 3.2 Blockchain Integration

- Establish a permissioned Hyperledger Fabric network.
- Configure participating organizations.
- Configure peers, channels, and identities.
- Develop smart contracts using chaincode.
- Store document integrity records on the blockchain.
- Store Document ID and document hash.
- Store timestamps and transaction references.
- Record document version information.
- Maintain links between successive integrity records.
- Retrieve blockchain transaction details.
- Verify recorded transactions.

## 3.3 Document Integrity Verification

- Recalculate document hashes during verification.
- Compare candidate file hashes with recorded hashes.
- Display verification results.
- Detect modified documents.
- Detect corrupted documents.
- Identify mismatched versions.
- Generate integrity alerts.
- Display original and candidate hashes.
- Display blockchain transaction references.
- Maintain verification history.

## 3.4 Blockchain Security

- Never store actual sensitive documents on the blockchain.
- Store only necessary integrity metadata.
- Restrict blockchain network participation.
- Authenticate blockchain transactions.
- Maintain transaction history.
- Handle transaction failures and retries.

### Important Integrity Principle

Downloading a document does not automatically change its hash.

The verification process must compare the hash of a candidate file against the recorded original hash.

A mismatch establishes that the candidate bytes differ from the recorded version. It does not independently establish whether the original document is authentic or factually true.

---

# MODULE 4 — IDENTITY, AUTHENTICATION AND ACCESS CONTROL

**Category:** Core Security Module  
**Foundation:** V1  
**Advanced Enhancements:** V2

## 4.1 User Authentication

- Administrator-controlled user provisioning.
- Secure login and logout.
- Identity management.
- Password reset.
- Multi-factor authentication.
- Session management.
- Session expiration.
- Account lockout policies.
- User account activation and deactivation.
- Secure authentication token handling.

## 4.2 Role-Based Access Control (RBAC)

Support the following initial roles:

- Super Administrator.
- Department Administrator.
- Investigating Officer.
- Police Officer.
- Forensic Expert.
- Prosecutor.
- Court Authority.
- Auditor.

Capabilities:

- Define user roles.
- Define role permissions.
- Restrict document uploads.
- Restrict document downloads.
- Restrict document modification.
- Restrict case creation and archival.
- Restrict case assignment and reassignment.

## 4.3 Attribute-Based Access Control (ABAC)

Access decisions may depend on:

- Department membership.
- Case assignment.
- Document classification.
- Case status.
- Organizational hierarchy.
- Contextual access policies.
- Temporary permissions.
- Authorization expiry and revocation.

## 4.4 Encryption and Security

- Encrypt documents at rest.
- Encrypt communication in transit using TLS.
- Secure encryption key management.
- Secure API authentication.
- Prevent unauthorized API access.
- Implement rate limiting.
- Validate and sanitize inputs.
- Implement secure file access.
- Secure backups.
- Implement security monitoring.

Foundational authentication and authorization must exist in V1. V2 strengthens integrity, encryption, and security controls.

---

# MODULE 5 — IMMUTABLE AND TAMPER-EVIDENT AUDIT TRAIL

**Category:** Core Security Module  
**Foundation:** V1  
**Advanced Enhancements:** V2

Track important activities performed throughout the platform.

## 5.1 Activity Tracking

Record:

- User login and logout.
- Case creation.
- Case updates.
- Case assignments.
- Document uploads.
- Document downloads.
- Document previews and access.
- Document version changes.
- Document deletion attempts.
- Permission changes.
- Document sharing.
- Document verification.
- Blockchain transactions.
- Legal hold creation and release.
- Approval and rejection actions.
- Unauthorized access attempts.

## 5.2 Audit Information

Each event should contain relevant information:

- User identity.
- Action.
- Affected resource.
- Timestamp.
- Action outcome.
- Relevant contextual information.

## 5.3 Audit Protection

- Prevent ordinary users from modifying audit records.
- Implement tamper-evident audit logging.
- Provide searchable audit logs.
- Generate audit reports.
- Restrict audit access according to authorization.

A database-only audit table must not be represented as inherently immutable. Stronger tamper evidence and independently protected audit storage are planned enhancements.

---

# MODULE 6 — AI-POWERED DOCUMENT INTELLIGENCE

**Category:** Artificial Intelligence  
**Primary Release:** V3

Technology direction: Python, FastAPI, OCR engines, machine learning models, embeddings, and LLM integrations.

## 6.1 Optical Character Recognition (OCR)

- Extract text from scanned PDFs.
- Extract text from images.
- Extract text from photographed documents.
- Support English OCR.
- Support Hindi OCR.
- Support selected additional Indian languages.
- Process multi-page documents.
- Preserve page references.
- Extract structured text.
- Store extracted text separately from original evidence.
- Allow users to review OCR output.
- Display OCR confidence scores.
- Flag low-confidence extraction for manual review.

## 6.2 Automatic Document Classification

Identify:

- FIR documents.
- Charge sheets.
- Witness statements.
- Forensic reports.
- Court orders.
- Investigation reports.
- Legal notices.
- Evidence records.

Additional capabilities:

- Automatically assign document categories.
- Allow manual classification correction.
- Record classification confidence.
- Preserve human review history.

## 6.3 Semantic Search

- Search documents using natural language.
- Search by document contents.
- Search by case context.
- Search by extracted entities.
- Search across authorized cases.
- Search using relevant phrases rather than exact filenames.
- Support multilingual search where feasible.
- Display matching document excerpts.
- Display source page references.
- Apply access permissions to all search results.

## 6.4 Document Summarization

- Summarize individual documents.
- Summarize FIRs.
- Summarize witness statements.
- Summarize forensic reports.
- Summarize charge sheets.
- Generate summaries of multiple documents.
- Generate case-level document summaries.
- Include citations to original documents.
- Include page references.
- Allow users to regenerate summaries.
- Clearly distinguish AI-generated summaries from original records.

## 6.5 Entity Extraction

Extract:

- Person names.
- Case numbers.
- Dates.
- Locations.
- Document types.
- Organization names.
- Addresses.
- Important identifiers.
- Relevant events.

Additional capabilities:

- Link extracted entities to source documents.
- Allow manual correction.
- Record extraction confidence.
- Maintain provenance.

---

# MODULE 7 — CROSS-DEPARTMENT INTEROPERABILITY

**Category:** Enterprise Integration  
**Primary Release:** V7

Connect authorized participants in the criminal justice ecosystem.

## 7.1 Department Workspaces

- Create separate department workspaces.
- Support police departments.
- Support forensic departments.
- Support prosecution departments.
- Support court departments.
- Support prison departments where applicable.

## 7.2 Information Sharing

- Secure API communication between departments.
- Share authorized case information.
- Share authorized documents.
- Control department-level access.
- Track interdepartmental document transfers.
- Maintain sharing history.
- Maintain integration logs.

## 7.3 External Integration

- Support external government API integration.
- Support standardized data exchange.
- Validate incoming department data.
- Handle integration failures.
- Implement retries.
- Maintain integration status and history.

Initial development may simulate departments and APIs.

Real ICJS, CCTNS, eCourts, eForensics or other government integrations require official access, authorization, and supported interfaces. ABHILEKH must not claim integration without actually implementing and validating it.

---

# MODULE 8 — INVESTIGATION ANALYTICS AND INTELLIGENCE

**Category:** Advanced Investigation Intelligence  
**Primary Release:** V4

Use information extracted from authorized investigation records to provide meaningful investigative insights.

## 8.1 Investigation Timelines

- Generate investigation timelines.
- Extract events from multiple documents.
- Identify important dates across reports.
- Organize events chronologically.
- Generate timelines from witness statements.
- Generate timelines from forensic reports.
- Generate timelines from investigation records.
- Link every extracted event to its source document and page.

## 8.2 Entity and Pattern Analysis

- Identify recurring entities.
- Identify connections between people.
- Identify connections between people and locations.
- Identify connections between events and dates.
- Identify connections between documents.
- Analyze patterns across authorized datasets.

## 8.3 Investigation Analysis

- Detect potential inconsistencies.
- Identify possible contradictions between statements.
- Display supporting source passages.
- Generate investigation summaries.
- Generate case-level analytical reports.
- Display investigation statistics.

AI-generated findings must be treated as investigative leads, not determinations of guilt or factual truth.

---

# MODULE 9 — AI INVESTIGATION COPILOT

**Category:** Flagship AI Feature  
**Primary Release:** V4

A natural-language assistant for authorized investigating officers and other permitted personnel.

## 9.1 Document Question Answering

- Ask questions about case documents.
- Summarize all documents associated with a case.
- Find important information across multiple documents.
- Identify important dates across reports.
- Generate chronological event sequences.
- Answer questions about forensic reports.
- Answer questions about investigation records.

## 9.2 Cross-Document Analysis

- Compare multiple witness statements.
- Identify potential contradictions.
- Explain relationships between extracted entities.
- Find documents related to a particular person.
- Find documents related to a particular location.
- Generate investigation timelines.
- Generate evidence summaries.

## 9.3 Report Generation

- Generate structured investigation reports.
- Provide citations to source documents.
- Include page numbers.
- Provide links to original documents.
- Distinguish source facts from AI-generated interpretations.

## 9.4 Context and Security

- Maintain conversation context within authorized cases.
- Respect user permissions during retrieval.
- Prevent unauthorized cross-case information retrieval.
- Indicate uncertainty when evidence is insufficient.
- Require human review of generated outputs.

---

# MODULE 10 — SMART DOCUMENT VALIDATION

**Category:** Data Quality and Document Intelligence  
**Primary Release:** V3

Automatically evaluate uploaded documents for completeness, consistency, and potential errors.

## Functional Capabilities

- Check mandatory fields.
- Check whether Case ID is present.
- Validate Case ID against the database.
- Check document type.
- Check required metadata.
- Check date formats.
- Identify missing information.
- Identify duplicate documents.
- Identify potentially similar documents.
- Detect exact duplicate uploads using hashes.
- Detect metadata inconsistencies.
- Detect possible document-to-case mismatches.
- Flag invalid document formats.
- Flag unreadable documents.
- Flag low-quality OCR results.
- Generate validation reports.
- Allow authorized personnel to resolve validation issues.

Validation results must not automatically alter original evidence.

---

# MODULE 11 — INVESTIGATION RELATIONSHIP MAPPING

**Category:** Advanced Investigation Intelligence  
**Primary Release:** V4

An interactive visual representation of relationships extracted from investigation records.

## 11.1 Graph Entities

Create nodes for:

- People.
- Organizations.
- Locations.
- Events.
- Documents.
- Dates.

## 11.2 Relationship Identification

- Establish relationships between people.
- Establish relationships between people and locations.
- Establish relationships between documents and events.
- Establish relationships between events and dates.
- Identify shared entities across documents.

## 11.3 Graph Visualization

- Display interactive relationship graphs.
- Filter graph by entity type.
- Filter graph by date.
- Allow users to inspect individual nodes.
- Open source documents from graph relationships.
- Display supporting evidence for every relationship.
- Allow investigators to manually add or correct relationships.
- Record manually created relationships separately from AI-inferred relationships.

A graph relationship must not be treated as proof of wrongdoing.

---

# MODULE 12 — REAL-TIME COLLABORATION

**Category:** Collaboration and Workflow  
**Primary Release:** V5

Allow authorized users to work together within shared investigation workspaces.

## 12.1 Live Collaboration

- Show users currently active in a case workspace.
- Display real-time presence.
- Support real-time notifications.
- Support live case activity updates.
- Support shared investigation workspaces.
- Synchronize shared notes.
- Support collaborative editing of working documents.
- Support concurrent editing.
- Handle editing conflicts.
- Maintain revision history.

## 12.2 Document Collaboration

- Share documents with authorized users.
- Comment on documents.
- Add annotations.
- Add comments to specific pages or passages.
- Mention team members.
- Assign document review tasks.
- Track review status.
- Request document approval.
- Approve or reject documents.
- Track reviewer activity.
- Notify users when comments or reviews are added.

## 12.3 Case Collaboration

- Shared case notes.
- Shared investigation timelines.
- Shared task management.
- Assign tasks to departments.
- Set task deadlines.
- Track task completion.
- Display collaborative activity feeds.
- Maintain collaboration history.

## 12.4 Evidence Protection

- Prevent collaborative editing of original evidence.
- Keep original evidence read-only.
- Store annotations separately.
- Allow creation of working copies.
- Maintain separate working-document versions.
- Track changes to working copies.
- Preserve original evidence hashes.
- Record collaboration actions in audit logs.

---

# MODULE 13 — LEGAL HOLD AND DATA PRESERVATION

**Category:** Evidence Lifecycle and Legal Preservation  
**Primary Release:** V6

Preserve records and associated information when they are subject to legal or investigation-related preservation requirements.

## Functional Capabilities

- Create legal holds.
- Identify relevant custodians.
- Identify relevant data sources.
- Send preservation notifications.
- Track custodian acknowledgements.
- Preserve relevant documents.
- Prevent normal deletion and retention processes from removing held records.
- Track preserved records.
- Record preservation timestamps.
- Maintain legal hold history.
- Support multiple legal holds.
- Release legal holds with appropriate authorization.
- Maintain release records.
- Integrate with external enterprise and cloud platforms where supported.

A hold inside ABHILEKH cannot independently prevent deletion in external systems without a working integration and appropriate authority.

---

# MODULE 14 — INVESTIGATION WORKFLOW AUTOMATION

**Category:** Workflow Management  
**Primary Release:** V5, with lifecycle enhancements in V6 and V7

Automate routine investigation and document-review workflows.

## Functional Capabilities

- Create configurable investigation workflows.
- Assign review tasks automatically.
- Notify supervisors about pending reviews.
- Trigger alerts when documents are uploaded.
- Trigger approval workflows.
- Track approval status.
- Support rejection and resubmission.
- Support deadline reminders.
- Support escalation of overdue tasks.
- Maintain workflow history.

Workflow automation must enforce role and authorization policies.

---

# MODULE 15 — LITIGATION AND LEGAL HANDOVER

**Category:** Legal Workflow  
**Primary Release:** V7

Prepare structured evidence and investigation packages for authorized legal handovers.

## Functional Capabilities

- Generate investigation evidence packages.
- Generate document indexes.
- Generate evidence reports.
- Include document hashes.
- Include chain-of-custody records.
- Include relevant audit records.
- Include investigation timelines.
- Include authorized AI-generated reports.
- Export documents in structured packages.
- Generate PDF reports.
- Generate Excel indexes.
- Prepare court submission packages.
- Track handover status.
- Support future eCourts and e-filing integration.

Digital signatures and external court submission workflows may be added through approved providers and officially supported interfaces.

---

# MODULE 16 — ANALYTICS DASHBOARD

**Category:** Analytics and Monitoring  
**Primary Release:** V7

Provide administrators and authorized users with visibility into platform activity and operational performance.

## Functional Capabilities

### Case Analytics
- Total investigations.
- Active investigations.
- Closed investigations.
- Pending investigations.
- Department-wise case distribution.
- Officer-wise case distribution.
- Investigation timelines and trends.

### Document Analytics
- Total uploaded documents.
- Document distribution by type.
- Pending document reviews.
- Document integrity verification statistics.
- Integrity alerts.

### Workflow Analytics
- Case activity analytics.
- Workflow performance.
- Review and approval status.
- Legal hold status.
- Department activity.

All dashboard information must respect user permissions and data-access boundaries.

---

# 4. RELEASE ROADMAP — V1 TO V7

ABHILEKH will be developed as one cumulative application.

Each release adds capabilities to the existing platform rather than creating a separate application.

## V1 — Case and Document Management

**Objective:** Establish the foundational application.

Modules:
- Case Management.
- Secure Digital Document Vault.
- Authentication and User Management.
- Department Management.
- Foundational RBAC and case-level authorization.
- Foundational Audit Logging.

Key deliverables:
- Next.js frontend.
- NestJS backend.
- PostgreSQL and Prisma.
- Keycloak authentication.
- MinIO document storage.
- Case management APIs.
- Document upload and retrieval.
- Document versioning.
- Basic audit history.

## V2 — Security and Evidence Integrity

**Objective:** Strengthen security and establish verifiable document integrity.

Modules and capabilities:
- Hyperledger Fabric integration.
- SHA-256 document hashing.
- Blockchain integrity records.
- Document verification.
- Integrity alerts.
- Enhanced encryption and key management.
- Advanced tamper-evident audit mechanisms.
- Security monitoring and access-control enhancements.

## V3 — AI Document Intelligence

**Objective:** Automate document processing and information extraction.

Modules and capabilities:
- OCR.
- Multilingual document processing.
- Automatic document classification.
- Semantic search.
- Document summarization.
- Entity extraction.
- Smart document validation.
- AI processing and review workflows.

Technology direction:
- Python.
- FastAPI.
- OCR engines.
- Hugging Face models.
- Embeddings.
- PostgreSQL full-text search and vector search.
- LLM integration.

## V4 — Investigation Intelligence

**Objective:** Turn authorized investigation records into searchable and analyzable intelligence.

Modules and capabilities:
- AI Investigation Copilot.
- Retrieval-Augmented Generation.
- Cross-document question answering.
- Investigation timeline generation.
- Potential contradiction detection.
- Investigation analytics.
- Entity and relationship extraction.
- Interactive relationship mapping.
- Evidence-linked analytical reports.

## V5 — Real-Time Collaboration

**Objective:** Enable coordinated work between authorized personnel.

Modules and capabilities:
- Real-time presence.
- Notifications.
- Shared workspaces.
- Collaborative notes.
- Document comments.
- Page-level annotations.
- Collaborative working-document editing.
- Task management.
- Document reviews.
- Approval and rejection workflows.
- Investigation workflow automation.

## V6 — Legal Hold and Preservation

**Objective:** Establish structured legal preservation and evidence lifecycle workflows.

Modules and capabilities:
- Legal hold creation.
- Custodian management.
- Preservation notifications.
- Acknowledgement tracking.
- Data-source preservation.
- Retention controls.
- Authorized hold release.
- Preservation history.
- External preservation integrations where supported.

## V7 — Enterprise Integration and Litigation

**Objective:** Extend ABHILEKH into an enterprise-level investigation and legal workflow ecosystem.

Modules and capabilities:
- Cross-department interoperability.
- Authorized government-system integrations.
- Standardized data exchange.
- Litigation handover.
- Evidence packages.
- Chain-of-custody reports.
- Legal document exports.
- Enterprise analytics dashboards.
- Integration monitoring.
- Operational monitoring and deployment enhancements.

---

# 5. CROSS-PLATFORM ARCHITECTURAL PRINCIPLES

These principles apply across all releases.

## 5.1 Original Evidence Preservation

Original uploaded evidence must never be silently overwritten by edited, transformed, or AI-generated content.

Working documents, annotations, extracted text, summaries and reports must be maintained separately.

## 5.2 Document Identity

Every document must have a unique Document ID.

Documents must maintain appropriate:
- Case ID.
- Version information.
- Uploader identity.
- Upload timestamp.
- Storage reference.
- Access permissions.
- Integrity information as implemented in the relevant release.

## 5.3 Authorization

- Enforce RBAC and ABAC where appropriate.
- Enforce access control in the backend.
- Respect department and case boundaries.
- Revoke access when authorization expires.
- Apply authorization to search and AI retrieval.
- Never rely exclusively on frontend access restrictions.

## 5.4 Auditability

Important activities must be traceable.

Audit records must capture relevant actors, resources, actions, timestamps and outcomes.

## 5.5 Blockchain Integrity

Blockchain stores hashes and necessary integrity metadata, not sensitive document binaries.

## 5.6 AI Separation

AI outputs must be stored separately from original records.

This includes:
- OCR text.
- Extracted entities.
- Summaries.
- Analytical findings.
- Generated reports.
- Annotations.

## 5.7 Evidence-Linked AI

AI-generated findings should provide:
- Source document references.
- Page references.
- Supporting passages where available.
- Confidence or uncertainty information.
- Human review mechanisms.

## 5.8 Secure Collaboration

Collaborative editing must never compromise original evidence.

## 5.9 Controlled Integrations

External government integrations must use officially supported interfaces and appropriate authorization.

---

# 6. NON-FUNCTIONAL PRODUCT REQUIREMENTS

## 6.1 Security

- Strong authentication.
- Least-privilege access.
- Server-side authorization.
- Encryption in transit and at rest.
- Secure file storage.
- Secure token handling.
- Rate limiting.
- Input validation.
- Auditability.
- Secure backup and recovery.
- Security monitoring.

## 6.2 Performance

- Efficient database queries.
- Appropriate indexing.
- Pagination.
- Efficient file upload and download.
- Asynchronous processing for expensive operations.
- Scalable AI processing.
- Responsive user experience.

## 6.3 Reliability

- Database consistency.
- Transaction handling.
- Error recovery.
- File-storage reliability.
- Backup and restoration.
- Background job retry handling.
- Monitoring and alerting.

## 6.4 Scalability

- Modular architecture.
- Clear separation of concerns.
- Maintainable backend modules.
- Extensible database design.
- Scalable object storage.
- Controlled introduction of additional services.
- Deployment flexibility.

## 6.5 Usability

- Clear navigation.
- Consistent design system.
- Responsive interfaces.
- Accessible components.
- Understandable validation and error messages.
- Efficient case and document workflows.
- Appropriate loading and empty states.

---

# 7. TECHNICAL DIRECTION

The following is the proposed technology direction for the product. Exact technologies and versions will be finalized in the system architecture documentation.

| Layer | Proposed Technology |
|---|---|
| Frontend | Next.js, React, TypeScript |
| UI | Tailwind CSS, Shadcn UI, Lucide React |
| Backend | NestJS, Node.js, TypeScript |
| API | REST |
| Database | PostgreSQL |
| ORM | Prisma |
| Identity | Keycloak, OpenID Connect |
| Object Storage | MinIO / S3-compatible storage |
| Cache and Queues | Redis, BullMQ |
| AI Services | Python, FastAPI |
| OCR | PaddleOCR / Tesseract evaluation |
| Machine Learning | Hugging Face ecosystem |
| Vector Search | pgvector initially |
| Blockchain | Hyperledger Fabric |
| Collaboration | Socket.IO, Yjs, Tiptap |
| Graph Visualization | Cytoscape.js |
| Containerization | Docker |
| Testing | Jest, Supertest, Playwright |
| Monitoring | Prometheus, Grafana, OpenTelemetry |

Technology should be introduced only when the relevant release requires it. Avoid prematurely introducing microservices, Kubernetes, Kafka, or additional databases without a demonstrated need.

---

# 8. DATA, PRIVACY AND RESPONSIBLE USE

ABHILEKH may process sensitive investigation-related information.

The product must follow these principles:

- Use synthetic data for development and demonstrations.
- Restrict access to authorized users.
- Avoid exposing confidential records to unauthorized external services.
- Protect sensitive personal information.
- Maintain access and sharing history.
- Apply appropriate retention and preservation controls.
- Keep AI-generated information distinguishable from original records.
- Provide human oversight for consequential investigative workflows.
- Avoid presenting AI-generated relationships or inconsistencies as established facts.
- Preserve source provenance.

Actual deployment must undergo appropriate legal, institutional, privacy and security review.

---

# 9. EXTERNAL INTEGRATION STRATEGY

ABHILEKH may eventually interact with:

- ICJS.
- CCTNS.
- eCourts.
- eForensics.
- Authorized police and forensic systems.
- Approved identity providers.
- External enterprise storage and preservation systems.

Integration must be based on:
- Official authorization.
- Supported APIs or data exchange mechanisms.
- Secure authentication.
- Data validation.
- Audit logging.
- Failure handling.
- Access-control enforcement.

The existence of an integration requirement does not imply that unrestricted access to an external government system is available.

---

# 10. PRODUCT SUCCESS METRICS

Product performance should eventually be evaluated through measurable indicators.

## Case Management
- Time required to create and retrieve cases.
- Percentage of cases with complete required metadata.
- Case assignment and workflow completion rates.

## Document Management
- Upload success rate.
- Document retrieval time.
- Document version tracking accuracy.
- Unauthorized access prevention.
- Document recovery success.

## Evidence Integrity
- Integrity verification success rate.
- Integrity mismatch detection.
- Verification record availability.

## AI Intelligence
- OCR accuracy by supported language.
- Document classification accuracy.
- Entity extraction quality.
- Search relevance.
- Citation accuracy.
- Human correction rate.

## Collaboration
- Review completion time.
- Approval turnaround time.
- Task completion rate.

## Platform Reliability
- Service availability.
- API response performance.
- Backup recovery success.
- Critical security defect count.

Specific numerical targets must be established after defining the deployment environment, test workload and product maturity.

---

# 11. PRODUCT CONSTRAINTS AND LIMITATIONS

1. ABHILEKH is initially being developed as a standalone platform.
2. External government integrations require formal access and authorization.
3. Blockchain records establish recorded integrity information, not the factual truth of a document.
4. AI findings require source references and human validation.
5. AI-generated contradictions are potential inconsistencies, not proof of deception.
6. Legal hold capabilities require control over the relevant data sources.
7. Legal admissibility and procedural compliance require appropriate legal validation.
8. Production deployment requires security assessment, operational controls and institutional approval.

---

# 12. RELEASE GOVERNANCE

ABHILEKH will use cumulative, version-controlled releases.

- V1 establishes foundational case and document management.
- V2 extends security and integrity capabilities.
- V3 introduces document intelligence.
- V4 introduces investigation intelligence.
- V5 introduces collaboration and workflow automation.
- V6 introduces legal hold and preservation.
- V7 introduces enterprise interoperability and litigation workflows.

Each release must:
- Have its own scope document.
- Have version-specific functional requirements.
- Have an implementation plan.
- Identify dependencies on previous releases.
- Include database and API impact assessments.
- Include appropriate security and testing reviews.
- Preserve existing functionality wherever practical.
- Update the master documentation when product decisions change.

A release must not be declared complete solely because its user interface or demonstration workflow works.

---

# 13. V1 INITIAL DEVELOPMENT STATUS

**Current active release:** V1 — Case and Document Management.

The initial development priority is to establish:

1. Authentication and user management.
2. Department management.
3. Role and case-level authorization.
4. Case management.
5. Secure document storage.
6. Document metadata and version management.
7. Audit logging.

Development will follow a database-first and backend-first approach, followed by frontend development and complete end-to-end testing.

The detailed implementation requirements are maintained separately in:

- `docs/versions/V1/SCOPE.md`
- `docs/versions/V1/REQUIREMENTS.md`
- `docs/versions/V1/IMPLEMENTATION_PLAN.md`

---

# 14. FINAL PRODUCT VISION

ABHILEKH aims to evolve from a secure digital investigation document management platform into an intelligent, traceable and collaborative investigation and legal workflow ecosystem.

Its foundation is secure case management and document preservation.

Its advanced capabilities are evidence integrity verification, AI-powered document intelligence, cross-document investigation analysis, collaborative workflows, legal preservation, and authorized interdepartmental integration.

The platform must consistently prioritize:

**Security. Integrity. Traceability. Intelligence. Collaboration. Reliability.**

These principles govern every release of ABHILEKH.
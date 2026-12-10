# Domain flows

[Documentation index](../README.md) - [Data model](data-model.md)

This page collects the four flows that define the product. All writes that touch shared counters are serializable transactions; see [Security and reliability](../operations/security.md).

## Registration and profile creation

```mermaid
sequenceDiagram
    actor U as User
    participant A as better-auth
    participant API as NestJS API
    participant DB as PostgreSQL
    participant Mail as SMTP

    U->>A: Sign up (email, password)
    A->>DB: Create User and Account
    A->>Mail: Send verification email
    A-->>U: Session token
    U->>API: POST /profile (specialty, profileType, city)
    Note over API: EmailVerifiedGuard blocks unverified accounts
    API->>DB: Create Profile linked to User
    API-->>U: Profile created
```

### Email links

Links in better-auth emails, for verification and password reset, are rewritten to the frontend pages `/verify-email` and `/reset-password` with the `FRONTEND_URL` variable. Those pages complete the flow through `authClient`, which proxies `/api/auth/*` to this API. The API remains the single authentication server and its endpoints are unchanged.

The API also exposes a custom better-auth endpoint, `GET /api/auth/check-email-verification?token=...`. Given a verification token, including an expired or already used one, it reports whether the account is already verified. The `/verify-email` page uses it to display the success screen when a user clicks an old link again, and the signup page shows a "check your inbox" confirmation with a resend action.

## Listing publication and application

```mermaid
sequenceDiagram
    actor I as Established doctor
    actor R as Locum doctor
    participant API as NestJS API
    participant DB as PostgreSQL

    I->>API: POST /replacement-listings (practiceId, dates, specialty)
    API->>DB: Create ReplacementListing (status = DRAFT)
    I->>API: PATCH /replacement-listings/:id/publish
    API->>DB: status = OPEN

    R->>API: GET /replacement-listings?specialty=...&city=...
    API->>DB: Search applicable listings (OPEN)
    API-->>R: Paginated listings with active application count

    R->>API: POST /applications (listingId, message)
    Note over API: Serializable transaction: limits, ownership, listing status
    API->>DB: Create Application (status = PENDING) + SUBMIT event
    API->>DB: Recalculate listing status (OPEN / FILLED)

    I->>API: PATCH /applications/:id/accept
    Note over API: Serializable transaction: accept, reject competitors, create Placement
    API->>DB: Application ACCEPTED, others REJECTED, Placement ACTIVE, listing FILLED
```

> **Note** - The browse feed answers the applicable set, `OPEN`. Capacity is an attribute (`applicationsCount` / `maxApplications`), not a status. `RECRUITING_LISTING_STATUSES` is the wider set the deletion guards and quotas use (`DRAFT`, `OPEN`, `FILLED`). See [Conventions](../reference/conventions.md).

## Listing lifecycle

```mermaid
stateDiagram-v2
    [*] --> DRAFT : creation
    DRAFT --> OPEN : publish
    OPEN --> FILLED : placement accepted
    FILLED --> OPEN : placement cancelled
    OPEN --> CLOSED : closed by owner
    FILLED --> CLOSED : closed by owner
    DRAFT --> CANCELLED : cancelled by owner
    OPEN --> CANCELLED : cancelled by owner, active applications auto-rejected
```

`status` is derived from the facts: `cancelledAt` wins, then `closedAt`, then an active `Placement` (`FILLED`), then the draft flag, else `OPEN`. Closing or cancelling rejects the active applications and journals a `LISTING_ENDED` event for each.

## Application lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING : applicant applies
    PENDING --> SHORTLISTED : owner shortlists
    SHORTLISTED --> PENDING : owner reopens
    PENDING --> ACCEPTED : owner accepts
    SHORTLISTED --> ACCEPTED : owner accepts
    PENDING --> REJECTED : owner rejects, or listing ended
    SHORTLISTED --> REJECTED : owner rejects, or listing ended
    REJECTED --> PENDING : owner reopens
    PENDING --> WITHDRAWN : applicant withdraws
    SHORTLISTED --> WITHDRAWN : applicant withdraws
    WITHDRAWN --> PENDING : applicant cancels the withdrawal
    ACCEPTED --> PENDING : owner cancels the placement
```

> **Note** - Every transition goes through one command executor (`decide` in `applications/domain/application-decision.ts`), in a serializable transaction, and appends an `ApplicationEvent`. The accepted candidate's siblings are rejected with a `REJECTED_BY_PLACEMENT` event that remembers their previous status; cancelling the placement restores exactly those. Once a listing is `FILLED`, `CLOSED` or `CANCELLED`, ordinary actions are refused (a withdrawal aside), and the filled placement can still be cancelled. The races are pinned over HTTP in `applications-transitions.e2e.test.ts`.

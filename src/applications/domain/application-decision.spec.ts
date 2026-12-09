import { describe, expect, test } from "bun:test";
import { deriveListingStatus } from "../../common/listing-status";
import type { ApplicationStatus } from "../../generated/prisma/enums";
import {
  ALL_COMMANDS,
  type ApplicationView,
  availableActions,
  type CommandType,
  type DecisionContext,
  decide,
  project,
} from "./application-decision";

const view = (overrides: Partial<ApplicationView> = {}): ApplicationView => ({
  id: "app-1",
  listingId: "listing-1",
  status: "PENDING",
  placement: null,
  ...overrides,
});

const context = (
  overrides: Partial<DecisionContext> = {},
): DecisionContext => ({
  listing: {
    id: "listing-1",
    status: "OPEN",
    closedAt: null,
    cancelledAt: null,
    activeApplications: 1,
    maxApplications: null,
    activePlacement: false,
  },
  siblings: [],
  rejectedByPlacement: [],
  placementId: "placement-1",
  ...overrides,
});

const STATUSES: ApplicationStatus[] = [
  "PENDING",
  "SHORTLISTED",
  "ACCEPTED",
  "REJECTED",
  "WITHDRAWN",
];

describe("decide", () => {
  test("shortlists only a pending application", () => {
    for (const status of STATUSES) {
      const outcome = decide(
        view({ status }),
        { type: "SHORTLIST" },
        "PRACTICE",
        context(),
      );
      expect(outcome.ok, status).toBe(status === "PENDING");
    }
  });

  test("accepts only an active application on a live listing", () => {
    for (const status of STATUSES) {
      const outcome = decide(
        view({ status }),
        { type: "ACCEPT" },
        "PRACTICE",
        context(),
      );
      expect(outcome.ok, status).toBe(
        status === "PENDING" || status === "SHORTLISTED",
      );
    }

    expect(
      decide(
        view({ status: "SHORTLISTED" }),
        { type: "ACCEPT" },
        "PRACTICE",
        context({
          listing: { ...context().listing, status: "FILLED" },
        }),
      ),
    ).toEqual({ ok: false, refusal: "LISTING_ENDED" });
  });

  test("accepting rejects every sibling and records why", () => {
    const outcome = decide(
      view({ status: "SHORTLISTED" }),
      { type: "ACCEPT" },
      "PRACTICE",
      context({
        siblings: [
          { id: "app-2", status: "PENDING" },
          { id: "app-3", status: "SHORTLISTED" },
        ],
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.decision.createPlacement).toEqual({
      id: "placement-1",
      applicationId: "app-1",
      listingId: "listing-1",
    });
    expect(outcome.decision.events).toHaveLength(3);
    expect(outcome.decision.events[1]).toMatchObject({
      applicationId: "app-2",
      command: "REJECTED_BY_PLACEMENT",
      actor: "PLATFORM",
      fromStatus: "PENDING",
      toStatus: "REJECTED",
      payload: { placementId: "placement-1", previousStatus: "PENDING" },
    });
  });

  test("rejects and withdraws only active applications", () => {
    for (const status of STATUSES) {
      const active = status === "PENDING" || status === "SHORTLISTED";
      expect(
        decide(view({ status }), { type: "REJECT" }, "PRACTICE", context()).ok,
        `reject ${status}`,
      ).toBe(active);
      expect(
        decide(view({ status }), { type: "WITHDRAW" }, "CANDIDATE", context())
          .ok,
        `withdraw ${status}`,
      ).toBe(active);
    }
  });

  test("reopens a rejected or shortlisted application on a live listing", () => {
    for (const status of STATUSES) {
      const outcome = decide(
        view({ status }),
        { type: "REOPEN" },
        "PRACTICE",
        context(),
      );
      expect(outcome.ok, status).toBe(
        status === "REJECTED" || status === "SHORTLISTED",
      );
    }

    expect(
      decide(
        view({ status: "REJECTED" }),
        { type: "REOPEN" },
        "PRACTICE",
        context({
          listing: { ...context().listing, cancelledAt: new Date() },
        }),
      ),
    ).toEqual({ ok: false, refusal: "LISTING_ENDED" });
  });

  test("cancels a withdrawal back to the status it left", () => {
    const outcome = decide(
      view({ status: "WITHDRAWN", withdrawnFrom: "SHORTLISTED" }),
      { type: "CANCEL_WITHDRAWAL" },
      "CANDIDATE",
      context(),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.decision.events[0]).toMatchObject({
      command: "CANCEL_WITHDRAWAL",
      fromStatus: "WITHDRAWN",
      toStatus: "SHORTLISTED",
    });
  });

  test("cancelling a placement restores the siblings it rejected", () => {
    const outcome = decide(
      view({
        status: "ACCEPTED",
        placement: { id: "placement-1", active: true },
      }),
      { type: "CANCEL_PLACEMENT", reason: "Erreur" },
      "PRACTICE",
      context({
        rejectedByPlacement: [{ id: "app-2", previousStatus: "SHORTLISTED" }],
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.decision.cancelPlacement).toEqual({
      id: "placement-1",
      reason: "Erreur",
    });
    expect(outcome.decision.events[1]).toMatchObject({
      applicationId: "app-2",
      command: "REACTIVATED",
      fromStatus: "REJECTED",
      toStatus: "SHORTLISTED",
    });
  });

  test("cancels a placement even when it filled the listing", () => {
    const outcome = decide(
      view({
        status: "ACCEPTED",
        placement: { id: "placement-1", active: true },
      }),
      { type: "CANCEL_PLACEMENT", reason: "Erreur" },
      "PRACTICE",
      context({ listing: { ...context().listing, status: "FILLED" } }),
    );

    expect(outcome.ok).toBe(true);
  });

  test("keeps each side to its own commands", () => {
    const practiceOnly = ["SHORTLIST", "ACCEPT", "REJECT", "REOPEN"] as const;
    const candidateOnly = ["WITHDRAW", "CANCEL_WITHDRAWAL"] as const;

    for (const type of practiceOnly) {
      expect(decide(view(), { type }, "CANDIDATE", context())).toEqual({
        ok: false,
        refusal: "NOT_AUTHORIZED",
      });
    }
    for (const type of candidateOnly) {
      expect(decide(view(), { type }, "PRACTICE", context())).toEqual({
        ok: false,
        refusal: "NOT_AUTHORIZED",
      });
    }
  });
});

describe("availableActions", () => {
  test("offers a pending row to the practice", () => {
    expect(availableActions(view(), "PRACTICE", context())).toEqual([
      "SHORTLIST",
      "ACCEPT",
      "REJECT",
    ]);
  });

  test("offers a shortlisted row the accept, reject and reopen", () => {
    expect(
      availableActions(view({ status: "SHORTLISTED" }), "PRACTICE", context()),
    ).toEqual(["ACCEPT", "REJECT", "REOPEN"]);
  });

  test("offers a rejected row only the reopen on a live listing", () => {
    expect(
      availableActions(view({ status: "REJECTED" }), "PRACTICE", context()),
    ).toEqual(["REOPEN"]);
    expect(
      availableActions(
        view({ status: "REJECTED" }),
        "PRACTICE",
        context({ listing: { ...context().listing, closedAt: new Date() } }),
      ),
    ).toEqual([]);
  });

  test("offers an accepted row the placement cancellation", () => {
    expect(
      availableActions(
        view({
          status: "ACCEPTED",
          placement: { id: "placement-1", active: true },
        }),
        "PRACTICE",
        context(),
      ),
    ).toEqual(["CANCEL_PLACEMENT"]);
  });

  test("offers the candidate its own actions", () => {
    expect(availableActions(view(), "CANDIDATE", context())).toEqual([
      "WITHDRAW",
    ]);
    expect(
      availableActions(
        view({ status: "WITHDRAWN", withdrawnFrom: "PENDING" }),
        "CANDIDATE",
        context(),
      ),
    ).toEqual(["CANCEL_WITHDRAWAL"]);
  });
});

describe("deriveListingStatus", () => {
  const facts = {
    current: "OPEN" as const,
    closedAt: null,
    cancelledAt: null,
    hasActivePlacement: false,
    activeApplications: 0,
    maxApplications: null,
  };

  test("keeps a draft unpublished", () => {
    expect(deriveListingStatus({ ...facts, current: "DRAFT" })).toBe("DRAFT");
  });

  test("derives capacity from the active applications", () => {
    expect(deriveListingStatus(facts)).toBe("OPEN");
    expect(deriveListingStatus({ ...facts, activeApplications: 2 })).toBe(
      "IN_DISCUSSION",
    );
    expect(
      deriveListingStatus({
        ...facts,
        activeApplications: 2,
        maxApplications: 2,
      }),
    ).toBe("FULL");
  });

  test("lets a placement and a closure win over capacity", () => {
    expect(deriveListingStatus({ ...facts, hasActivePlacement: true })).toBe(
      "FILLED",
    );
    expect(
      deriveListingStatus({
        ...facts,
        hasActivePlacement: true,
        closedAt: new Date(),
      }),
    ).toBe("CLOSED");
    expect(deriveListingStatus({ ...facts, cancelledAt: new Date() })).toBe(
      "CANCELLED",
    );
  });

  test("falls back to capacity once the placement is cancelled", () => {
    expect(
      deriveListingStatus({
        ...facts,
        current: "FILLED",
        activeApplications: 1,
        hasActivePlacement: false,
      }),
    ).toBe("IN_DISCUSSION");
  });
});

const PRACTICE_MATRIX: Record<CommandType, ApplicationStatus[]> = {
  SHORTLIST: ["PENDING"],
  ACCEPT: ["PENDING", "SHORTLISTED"],
  REJECT: ["PENDING", "SHORTLISTED"],
  REOPEN: ["SHORTLISTED", "REJECTED"],
  CANCEL_PLACEMENT: ["ACCEPTED"],
  WITHDRAW: [],
  CANCEL_WITHDRAWAL: [],
};

const CANDIDATE_MATRIX: Record<CommandType, ApplicationStatus[]> = {
  SHORTLIST: [],
  ACCEPT: [],
  REJECT: [],
  REOPEN: [],
  CANCEL_PLACEMENT: [],
  WITHDRAW: ["PENDING", "SHORTLISTED"],
  CANCEL_WITHDRAWAL: ["WITHDRAWN"],
};

describe("the full command matrix", () => {
  const row = (status: ApplicationStatus) =>
    view({
      status,
      placement:
        status === "ACCEPTED" ? { id: "placement-1", active: true } : null,
      withdrawnFrom: status === "WITHDRAWN" ? "PENDING" : null,
    });

  test("allows exactly the documented commands, per status and actor", () => {
    for (const status of STATUSES) {
      for (const type of ALL_COMMANDS) {
        expect(
          decide(row(status), { type }, "PRACTICE", context()).ok,
          `practice ${type} from ${status}`,
        ).toBe(PRACTICE_MATRIX[type].includes(status));
        expect(
          decide(row(status), { type }, "CANDIDATE", context()).ok,
          `candidate ${type} from ${status}`,
        ).toBe(CANDIDATE_MATRIX[type].includes(status));
      }
    }
  });

  test("refuses an acceptance or a reopen on a listing that has ended", () => {
    for (const listing of [
      { ...context().listing, status: "CLOSED" as const },
      { ...context().listing, status: "CANCELLED" as const },
      { ...context().listing, status: "FILLED" as const },
      { ...context().listing, closedAt: new Date() },
      { ...context().listing, cancelledAt: new Date() },
    ]) {
      expect(
        decide(view(), { type: "ACCEPT" }, "PRACTICE", {
          ...context(),
          listing,
        }).ok,
      ).toBe(false);
      expect(
        decide(view({ status: "REJECTED" }), { type: "REOPEN" }, "PRACTICE", {
          ...context(),
          listing,
        }).ok,
      ).toBe(false);
    }
  });

  test("ends every ordinary action with the listing, the withdrawal aside", () => {
    for (const status of [
      "FILLED",
      "CLOSED",
      "CLOSED_NO_CANDIDATE",
      "CANCELLED",
    ] as const) {
      const listing = { ...context().listing, status };
      for (const type of ALL_COMMANDS) {
        if (type === "CANCEL_PLACEMENT" || type === "WITHDRAW") continue;
        expect(
          decide(row("PENDING"), { type }, "PRACTICE", {
            ...context(),
            listing,
          }).ok,
          `practice ${type} on ${status}`,
        ).toBe(false);
        expect(
          decide(row("PENDING"), { type }, "CANDIDATE", {
            ...context(),
            listing,
          }).ok,
          `candidate ${type} on ${status}`,
        ).toBe(false);
      }
      expect(
        decide(row("PENDING"), { type: "WITHDRAW" }, "CANDIDATE", {
          ...context(),
          listing,
        }).ok,
        `withdraw on ${status}`,
      ).toBe(true);
    }
  });

  test("refuses a second acceptance while a placement is active", () => {
    const outcome = decide(view(), { type: "ACCEPT" }, "PRACTICE", {
      ...context(),
      listing: { ...context().listing, activePlacement: true },
    });

    expect(outcome).toEqual({ ok: false, refusal: "LISTING_NOT_ACCEPTING" });
  });
});

describe("project", () => {
  const stored = (
    overrides: Partial<Parameters<typeof project>[0][number]>,
  ) => ({
    command: "SUBMIT" as const,
    toStatus: "PENDING" as const,
    decisionSource: null,
    reason: null,
    createdAt: new Date("2026-08-20T08:00:00.000Z"),
    ...overrides,
  });

  test("returns null for an empty stream", () => {
    expect(project([])).toBeNull();
  });

  test("replays a rejection, a reopen and an acceptance", () => {
    const projection = project([
      stored({}),
      stored({
        command: "REJECT",
        toStatus: "REJECTED",
        decisionSource: "PRACTICE_REJECTED",
        reason: "No fit",
        createdAt: new Date("2026-08-21T08:00:00.000Z"),
      }),
      stored({
        command: "REOPEN",
        createdAt: new Date("2026-08-22T08:00:00.000Z"),
      }),
      stored({
        command: "ACCEPT",
        toStatus: "ACCEPTED",
        decisionSource: "PRACTICE_ACCEPTED",
        createdAt: new Date("2026-08-23T08:00:00.000Z"),
      }),
    ]);

    expect(projection).toMatchObject({
      status: "ACCEPTED",
      decisionSource: "PRACTICE_ACCEPTED",
      rejectionReason: null,
      placementActive: true,
    });
  });

  test("keeps the answered stamp through a withdrawal and clears it on reopen", () => {
    const withdrawn = project([
      stored({ command: "SHORTLIST", toStatus: "SHORTLISTED" }),
      stored({ command: "WITHDRAW", toStatus: "WITHDRAWN" }),
    ]);
    expect(withdrawn?.respondedAt).not.toBeNull();

    const reopened = project([
      stored({ command: "SHORTLIST", toStatus: "SHORTLISTED" }),
      stored({ command: "WITHDRAW", toStatus: "WITHDRAWN" }),
      stored({ command: "CANCEL_WITHDRAWAL", toStatus: "SHORTLISTED" }),
      stored({ command: "REOPEN", toStatus: "PENDING" }),
    ]);
    expect(reopened?.respondedAt).toBeNull();
  });
});

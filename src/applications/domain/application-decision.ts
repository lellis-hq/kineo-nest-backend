import type {
  ApplicationActor,
  ApplicationCommand,
  ApplicationStatus,
  DecisionSource,
  ListingStatus,
} from "../../generated/prisma/enums";
import { PLATFORM_REJECTION_REASONS } from "../rejection-reasons";

export const ACTIVE_STATUSES: readonly ApplicationStatus[] = [
  "PENDING",
  "SHORTLISTED",
];

export interface PlacementView {
  id: string;
  active: boolean;
}

export interface ApplicationView {
  id: string;
  listingId: string;
  status: ApplicationStatus;
  placement: PlacementView | null;
  withdrawnFrom?: ApplicationStatus | null;
}

export interface ListingContext {
  id: string;
  status: ListingStatus;
  closedAt: Date | null;
  cancelledAt: Date | null;
  activeApplications: number;
  maxApplications: number | null;
  activePlacement: boolean;
}

export interface SiblingView {
  id: string;
  status: ApplicationStatus;
}

export interface RejectedSiblingView {
  id: string;
  previousStatus: ApplicationStatus;
}

export interface DecisionContext {
  listing: ListingContext;
  siblings: SiblingView[];
  rejectedByPlacement: RejectedSiblingView[];
  placementId?: string;
}

export const ALL_COMMANDS = [
  "SHORTLIST",
  "ACCEPT",
  "REJECT",
  "WITHDRAW",
  "REOPEN",
  "CANCEL_WITHDRAWAL",
  "CANCEL_PLACEMENT",
] as const;

export type CommandType = (typeof ALL_COMMANDS)[number];

export interface Command {
  type: CommandType;
  reason?: string;
}

export type DecisionRefusal =
  | "NOT_AUTHORIZED"
  | "NOT_SHORTLISTABLE"
  | "NOT_ACCEPTABLE"
  | "NOT_REJECTABLE"
  | "NOT_WITHDRAWABLE"
  | "NOT_REOPENABLE"
  | "LISTING_NOT_ACCEPTING"
  | "LISTING_ENDED";

export interface PlannedEvent {
  applicationId: string;
  command: ApplicationCommand;
  actor: ApplicationActor;
  fromStatus: ApplicationStatus | null;
  toStatus: ApplicationStatus;
  decisionSource?: DecisionSource | null;
  reason?: string | null;
  payload?: Record<string, unknown> | null;
}

export interface Decision {
  events: PlannedEvent[];
  createPlacement?: {
    id: string;
    applicationId: string;
    listingId: string;
  };
  cancelPlacement?: { id: string; reason: string };
  recountListing: boolean;
}

export type DecisionOutcome =
  | { ok: true; decision: Decision }
  | { ok: false; refusal: DecisionRefusal };

const PRACTICE_COMMANDS: ReadonlySet<CommandType> = new Set([
  "SHORTLIST",
  "ACCEPT",
  "REJECT",
  "REOPEN",
  "CANCEL_PLACEMENT",
]);

const CANDIDATE_COMMANDS: ReadonlySet<CommandType> = new Set([
  "WITHDRAW",
  "CANCEL_WITHDRAWAL",
]);

function refuse(refusal: DecisionRefusal): DecisionOutcome {
  return { ok: false, refusal };
}

function isActive(status: ApplicationStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

function isListingEnded(listing: ListingContext): boolean {
  return (
    Boolean(listing.cancelledAt) ||
    Boolean(listing.closedAt) ||
    ["FILLED", "CLOSED", "CLOSED_NO_CANDIDATE", "CANCELLED"].includes(
      listing.status,
    )
  );
}

function isListingClosed(listing: ListingContext): boolean {
  return (
    Boolean(listing.cancelledAt) ||
    Boolean(listing.closedAt) ||
    ["CLOSED", "CLOSED_NO_CANDIDATE", "CANCELLED"].includes(listing.status)
  );
}

function isListingApplicable(listing: ListingContext): boolean {
  return listing.status === "OPEN" || listing.status === "IN_DISCUSSION";
}

function event(
  view: ApplicationView,
  command: ApplicationCommand,
  actor: ApplicationActor,
  toStatus: ApplicationStatus,
  extra: Partial<PlannedEvent> = {},
): PlannedEvent {
  return {
    applicationId: view.id,
    command,
    actor,
    fromStatus: view.status,
    toStatus,
    ...extra,
  };
}

export function decide(
  view: ApplicationView,
  command: Command,
  actor: ApplicationActor,
  context: DecisionContext,
): DecisionOutcome {
  if (PRACTICE_COMMANDS.has(command.type) && actor !== "PRACTICE") {
    return refuse("NOT_AUTHORIZED");
  }
  if (CANDIDATE_COMMANDS.has(command.type) && actor !== "CANDIDATE") {
    return refuse("NOT_AUTHORIZED");
  }

  if (
    command.type !== "CANCEL_PLACEMENT" &&
    command.type !== "WITHDRAW" &&
    isListingEnded(context.listing)
  ) {
    return refuse("LISTING_ENDED");
  }

  switch (command.type) {
    case "SHORTLIST": {
      if (view.status !== "PENDING") return refuse("NOT_SHORTLISTABLE");
      return {
        ok: true,
        decision: {
          events: [event(view, "SHORTLIST", actor, "SHORTLISTED")],
          recountListing: false,
        },
      };
    }

    case "ACCEPT": {
      if (!isActive(view.status)) return refuse("NOT_ACCEPTABLE");
      if (context.listing.activePlacement)
        return refuse("LISTING_NOT_ACCEPTING");
      const placementId = context.placementId ?? "";
      const events: PlannedEvent[] = [
        event(view, "ACCEPT", actor, "ACCEPTED", {
          decisionSource: "PRACTICE_ACCEPTED",
          payload: { placementId },
        }),
      ];
      for (const sibling of context.siblings) {
        events.push({
          applicationId: sibling.id,
          command: "REJECTED_BY_PLACEMENT",
          actor: "PLATFORM",
          fromStatus: sibling.status,
          toStatus: "REJECTED",
          decisionSource: "PRACTICE_REJECTED",
          reason: PLATFORM_REJECTION_REASONS.anotherCandidateRetained,
          payload: { placementId, previousStatus: sibling.status },
        });
      }
      return {
        ok: true,
        decision: {
          events,
          createPlacement: {
            id: placementId,
            applicationId: view.id,
            listingId: view.listingId,
          },
          recountListing: true,
        },
      };
    }

    case "REJECT": {
      if (!isActive(view.status)) return refuse("NOT_REJECTABLE");
      return {
        ok: true,
        decision: {
          events: [
            event(view, "REJECT", actor, "REJECTED", {
              decisionSource: "PRACTICE_REJECTED",
              reason: command.reason ?? null,
              payload: { previousStatus: view.status },
            }),
          ],
          recountListing: true,
        },
      };
    }

    case "WITHDRAW": {
      if (!isActive(view.status)) return refuse("NOT_WITHDRAWABLE");
      return {
        ok: true,
        decision: {
          events: [
            event(view, "WITHDRAW", actor, "WITHDRAWN", {
              decisionSource: "CANDIDATE_WITHDREW",
              reason: command.reason ?? null,
              payload: { previousStatus: view.status },
            }),
          ],
          recountListing: true,
        },
      };
    }

    case "REOPEN": {
      if (view.status !== "REJECTED" && view.status !== "SHORTLISTED") {
        return refuse("NOT_REOPENABLE");
      }
      return {
        ok: true,
        decision: {
          events: [
            event(view, "REOPEN", actor, "PENDING", {
              payload: { previousStatus: view.status },
            }),
          ],
          recountListing: true,
        },
      };
    }

    case "CANCEL_WITHDRAWAL": {
      if (view.status !== "WITHDRAWN") return refuse("NOT_WITHDRAWABLE");
      if (!isListingApplicable(context.listing)) {
        return refuse("LISTING_NOT_ACCEPTING");
      }
      const previousStatus = view.withdrawnFrom ?? "PENDING";
      return {
        ok: true,
        decision: {
          events: [
            event(view, "CANCEL_WITHDRAWAL", actor, previousStatus, {
              payload: { previousStatus },
            }),
          ],
          recountListing: true,
        },
      };
    }

    case "CANCEL_PLACEMENT": {
      if (view.status !== "ACCEPTED" || !view.placement?.active) {
        return refuse("NOT_ACCEPTABLE");
      }
      if (isListingClosed(context.listing)) {
        return refuse("LISTING_NOT_ACCEPTING");
      }
      const placementId = view.placement.id;
      const events: PlannedEvent[] = [
        event(view, "CANCEL_PLACEMENT", actor, "PENDING", {
          payload: { placementId },
        }),
      ];
      for (const sibling of context.rejectedByPlacement) {
        events.push({
          applicationId: sibling.id,
          command: "REACTIVATED",
          actor: "PLATFORM",
          fromStatus: "REJECTED",
          toStatus: sibling.previousStatus,
          payload: { placementId, restoredStatus: sibling.previousStatus },
        });
      }
      return {
        ok: true,
        decision: {
          events,
          cancelPlacement: { id: placementId, reason: command.reason ?? "" },
          recountListing: true,
        },
      };
    }
  }
}

export function availableActions(
  view: ApplicationView,
  actor: ApplicationActor,
  context: DecisionContext,
): CommandType[] {
  const guardContext: DecisionContext = {
    ...context,
    siblings: [],
    rejectedByPlacement: [],
  };
  return ALL_COMMANDS.filter(
    (type) => decide(view, { type }, actor, guardContext).ok,
  );
}

export interface StoredEventView {
  command: ApplicationCommand;
  toStatus: ApplicationStatus;
  decisionSource: DecisionSource | null;
  reason: string | null;
  createdAt: Date;
}

export interface ApplicationProjection {
  status: ApplicationStatus;
  decisionSource: DecisionSource | null;
  rejectionReason: string | null;
  withdrawnReason: string | null;
  respondedAt: Date | null;
  placementActive: boolean;
}

export function project(
  events: StoredEventView[],
): ApplicationProjection | null {
  if (events.length === 0) {
    return null;
  }

  let projection: ApplicationProjection = {
    status: "PENDING",
    decisionSource: null,
    rejectionReason: null,
    withdrawnReason: null,
    respondedAt: null,
    placementActive: false,
  };

  for (const event of events) {
    projection = {
      status: event.toStatus,
      decisionSource: event.decisionSource,
      rejectionReason: event.toStatus === "REJECTED" ? event.reason : null,
      withdrawnReason: event.toStatus === "WITHDRAWN" ? event.reason : null,
      respondedAt:
        event.toStatus === "PENDING"
          ? null
          : event.toStatus === "WITHDRAWN"
            ? projection.respondedAt
            : event.createdAt,
      placementActive:
        event.command === "ACCEPT"
          ? true
          : event.command === "CANCEL_PLACEMENT"
            ? false
            : projection.placementActive,
    };
  }

  return projection;
}

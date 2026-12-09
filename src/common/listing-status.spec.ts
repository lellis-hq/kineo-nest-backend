import { describe, expect, it } from "bun:test";
import { ListingStatus } from "../generated/prisma/enums";
import {
  APPLICABLE_LISTING_STATUSES,
  deriveListingStatus,
  isRecruitingListingStatus,
  isTerminalListingStatus,
  TERMINAL_LISTING_STATUSES,
} from "./listing-status";

const EVERY_STATUS = Object.values(ListingStatus);

describe("deriveListingStatus", () => {
  it("is OPEN while in circulation, whatever the application count", () => {
    for (const activeApplications of [0, 1, 99]) {
      expect(
        deriveListingStatus({
          current: ListingStatus.OPEN,
          activeApplications,
        }),
      ).toBe(ListingStatus.OPEN);
    }
  });

  it("never publishes a draft", () => {
    expect(
      deriveListingStatus({
        current: ListingStatus.DRAFT,
        activeApplications: 0,
      }),
    ).toBe(ListingStatus.DRAFT);
  });

  it("lets a placement win over the application count", () => {
    expect(
      deriveListingStatus({
        current: ListingStatus.OPEN,
        activeApplications: 0,
        hasActivePlacement: true,
      }),
    ).toBe(ListingStatus.FILLED);
  });

  it("keeps a closure while its fact is set", () => {
    expect(
      deriveListingStatus({
        current: ListingStatus.OPEN,
        activeApplications: 0,
        closedAt: new Date(),
      }),
    ).toBe(ListingStatus.CLOSED);
    expect(
      deriveListingStatus({
        current: ListingStatus.FILLED,
        activeApplications: 0,
        cancelledAt: new Date(),
      }),
    ).toBe(ListingStatus.CANCELLED);
  });

  it("falls back to OPEN once a placement is gone", () => {
    expect(
      deriveListingStatus({
        current: ListingStatus.FILLED,
        activeApplications: 1,
      }),
    ).toBe(ListingStatus.OPEN);
  });
});

describe("listing status guards", () => {
  it("keeps a placement-bearing listing among the recruiting ones", () => {
    expect(isTerminalListingStatus(ListingStatus.FILLED)).toBe(false);
    expect(isRecruitingListingStatus(ListingStatus.FILLED)).toBe(true);
  });

  it("only admits OPEN to a new application", () => {
    for (const status of EVERY_STATUS) {
      expect(APPLICABLE_LISTING_STATUSES.includes(status)).toBe(
        status === ListingStatus.OPEN,
      );
    }
  });

  it("gives every status a home: recruiting or terminal", () => {
    for (const status of EVERY_STATUS) {
      expect(
        isRecruitingListingStatus(status) || isTerminalListingStatus(status),
        status,
      ).toBe(true);
    }
  });

  it("names the two statuses a listing ends in", () => {
    expect([...TERMINAL_LISTING_STATUSES].sort()).toEqual(
      [ListingStatus.CLOSED, ListingStatus.CANCELLED].sort(),
    );
  });
});

import { randomUUID } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  ACTIVE_APPLICATION_STATUSES,
  APPLICABLE_LISTING_STATUSES,
  deriveListingStatus,
  recalcListingStatus,
} from "../common/listing-status";
import { paginate, paginationMeta } from "../common/pagination";
import { isRecordNotFound, isUniqueConstraint } from "../common/prisma-errors";
import { getOwnedProfile, getOwnedProfileId } from "../common/profile-lookup";
import { REFUSAL_CODES, refusal } from "../common/refusal";
import { runSerializableTransaction } from "../common/serializable-transaction";
import { Prisma } from "../generated/prisma/client";
import type {
  ApplicationActor,
  ApplicationStatus,
} from "../generated/prisma/enums";
import { PrismaService } from "../prisma.service";
import { toApplicationDto } from "./application.mapper";
import { recordApplicationEvent } from "./application-events";
import {
  type ApplicationView,
  availableActions,
  type Command,
  type DecisionContext,
  type DecisionRefusal,
  decide,
  type PlannedEvent,
  type RejectedSiblingView,
} from "./domain/application-decision";
import { CancelPlacementDto } from "./dto/cancel-placement.dto";
import { CreateApplicationDto } from "./dto/create-application.dto";
import type { FindApplicationsDto } from "./dto/find-applications.dto";
import { RejectApplicationDto } from "./dto/reject-application.dto";
import { UpdateApplicationDto } from "./dto/update-application.dto";
import { WithdrawApplicationDto } from "./dto/withdraw-application.dto";
import {
  REJECTION_BUCKET_KEYS,
  type RejectionBucket,
  rejectionBucketWhere,
  zeroBucketCounts,
} from "./rejection-buckets";

// The mapper publishes name and image and nothing else, so a paginated list
// does not need the email, the verification flag and the timestamps that
// `include: { user: true }` pulled in on every row. `deletedAt` is fetched
// because it names an anonymized applicant (see the mapper), never sent.
const USER_CARD_SELECT = { name: true, image: true, deletedAt: true } as const;

@Injectable()
export class ApplicationsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Totals per status over the whole collection, so tab counters stay stable
   * across pages and filters.
   */
  /**
   * One count per situation, each its own query.
   *
   * Three cheap counts rather than one `groupBy` on `rejectionReason`, because
   * that column holds free text: grouping by it returns a row per distinct sentence
   * a practice ever typed, so its row count is bounded by the practices rather than
   * by the applications. Three known predicates are bounded by three.
   */
  private async countApplicationsByBucket(
    scope: Prisma.ApplicationWhereInput,
  ): Promise<Record<RejectionBucket, number>> {
    const counts = zeroBucketCounts();

    await Promise.all(
      REJECTION_BUCKET_KEYS.map(async (bucket) => {
        counts[bucket] = await this.prisma.application.count({
          where: { ...scope, ...rejectionBucketWhere(bucket) },
        });
      }),
    );

    return counts;
  }

  private async countApplicationsByStatus(
    where: Prisma.ApplicationWhereInput,
  ): Promise<{ total: number } & Record<ApplicationStatus, number>> {
    const grouped = await this.prisma.application.groupBy({
      by: ["status"],
      where,
      _count: true,
    });

    const counts = {
      total: 0,
      PENDING: 0,
      SHORTLISTED: 0,
      ACCEPTED: 0,
      REJECTED: 0,
      WITHDRAWN: 0,
    } as { total: number } & Record<ApplicationStatus, number>;

    for (const row of grouped) {
      counts[row.status] = row._count;
      counts.total += row._count;
    }

    return counts;
  }

  async create(userId: string, dto: CreateApplicationDto) {
    const profile = await getOwnedProfile(this.prisma, userId);

    if (profile.profileType === "INSTALLED") {
      throw new ForbiddenException(
        "Only replacement profiles can apply to listings",
      );
    }

    try {
      const application = await runSerializableTransaction(
        this.prisma,
        async (tx) => {
          const maxApplications = this.config.get<number>(
            "limits.activeApplicationsPerProfile",
          );
          if (maxApplications) {
            const activeCount = await tx.application.count({
              where: {
                applicantId: profile.id,
                status: { in: ACTIVE_APPLICATION_STATUSES },
              },
            });

            if (activeCount >= maxApplications) {
              throw refusal(
                REFUSAL_CODES.applicationQuotaReached,
                `You cannot have more than ${maxApplications} active applications`,
              );
            }
          }

          const listing = await tx.replacementListing.findUnique({
            where: { id: dto.listingId },
          });
          if (!listing) {
            throw new NotFoundException(`Listing ${dto.listingId} not found`);
          }
          if (listing.createdById === profile.id) {
            throw new ForbiddenException(
              "You cannot apply to your own listing",
            );
          }
          if (!APPLICABLE_LISTING_STATUSES.includes(listing.status)) {
            throw refusal(
              REFUSAL_CODES.applicationListingNotAccepting,
              "This listing is not accepting applications",
            );
          }

          const activeListingCount = await tx.application.count({
            where: {
              listingId: listing.id,
              status: { in: ACTIVE_APPLICATION_STATUSES },
            },
          });
          if (
            listing.maxApplications &&
            activeListingCount >= listing.maxApplications
          ) {
            throw refusal(
              REFUSAL_CODES.applicationListingLimitReached,
              "This listing has reached its application limit",
            );
          }

          const created = await tx.application.create({
            data: {
              listingId: listing.id,
              applicantId: profile.id,
              message: dto.message,
            },
          });

          await recordApplicationEvent(tx, {
            applicationId: created.id,
            command: "SUBMIT",
            fromStatus: null,
            toStatus: "PENDING",
            actor: "CANDIDATE",
          });

          await tx.replacementListing.update({
            where: { id: listing.id },
            data: {
              // The same derivation the settle paths use, with the
              // application being created included in the count.
              status: deriveListingStatus({
                current: listing.status,
                activeApplications: activeListingCount + 1,
              }),
            },
          });

          return created;
        },
      );

      return toApplicationDto(application);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException({
          statusCode: 409,
          code: REFUSAL_CODES.applicationAlreadyExists,
          message: "You already applied to this listing",
        });
      }
      throw error;
    }
  }

  async findForListing(
    listingId: string,
    userId: string,
    filters: FindApplicationsDto,
  ) {
    const profile = await getOwnedProfile(this.prisma, userId);

    const listing = await this.prisma.replacementListing.findUnique({
      where: { id: listingId },
    });

    if (!listing) {
      throw new NotFoundException(`Listing ${listingId} not found`);
    }

    if (listing.createdById !== profile.id) {
      throw new ForbiddenException("You do not own this listing");
    }

    const { page, limit, skip } = paginate(filters);
    const where = { listingId, status: filters.status };

    const [data, total, counts, activePlacements] = await Promise.all([
      this.prisma.application.findMany({
        where,
        skip,
        take: limit,
        // createdAt is not unique, so ordering by it alone leaves Postgres free to
        // return two rows in either order between two pages: offset pagination then
        // repeats one and skips the other. The id breaks the tie.
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: {
          applicant: { include: { user: { select: USER_CARD_SELECT } } },
          placement: { select: { id: true, status: true } },
        },
      }),
      this.prisma.application.count({ where }),
      this.countApplicationsByStatus({ listingId }),
      this.prisma.placement.count({
        where: { listingId, status: "ACTIVE" },
      }),
    ]);

    const guardContext: DecisionContext = {
      listing: {
        id: listing.id,
        status: listing.status,
        closedAt: listing.closedAt,
        cancelledAt: listing.cancelledAt,
        activeApplications: (counts.PENDING ?? 0) + (counts.SHORTLISTED ?? 0),
        maxApplications: listing.maxApplications,
        activePlacement: activePlacements > 0,
      },
      siblings: [],
      rejectedByPlacement: [],
    };

    return {
      data: data.map((row) => ({
        ...toApplicationDto(row),
        availableActions: availableActions(
          {
            id: row.id,
            listingId: row.listingId,
            status: row.status,
            placement: row.placement
              ? {
                  id: row.placement.id,
                  active: row.placement.status === "ACTIVE",
                }
              : null,
          },
          "PRACTICE",
          guardContext,
        ),
      })),
      meta: {
        ...paginationMeta(total, page, limit),
        counts,
      },
    };
  }

  async findMine(userId: string, filters: FindApplicationsDto) {
    const profile = await getOwnedProfile(this.prisma, userId);

    const { page, limit, skip } = paginate(filters);

    // Combined rather than spread: `rejectionBucketWhere` carries its own `status`,
    // and spreading it over this object silently overwrote the caller's. A client
    // sending `bucket=REFUSED&status=PENDING` — which the two chip rows do exactly
    // that — got the rejections back instead of nothing, and nothing looked broken.
    const where: Prisma.ApplicationWhereInput = {
      applicantId: profile.id,
      listingId: filters.listingId,
      AND: [
        ...(filters.status ? [{ status: filters.status }] : []),
        ...(filters.bucket ? [rejectionBucketWhere(filters.bucket)] : []),
      ],
    };

    // The counters answer over the whole collection, not the filtered slice — a chip
    // that counted what it just filtered would always read as the page size.
    const unfiltered = {
      applicantId: profile.id,
      listingId: filters.listingId,
    };

    const [data, total, counts, bucketCounts, unseenOpenCount, respondedCount] =
      await Promise.all([
        this.prisma.application.findMany({
          where,
          skip,
          take: limit,
          // createdAt is not unique, so ordering by it alone leaves Postgres free to
          // return two rows in either order between two pages: offset pagination then
          // repeats one and skips the other. The id breaks the tie.
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          include: {
            listing: { include: { practice: true } },
            placement: true,
          },
        }),
        this.prisma.application.count({ where }),
        this.countApplicationsByStatus(unfiltered),
        this.countApplicationsByBucket(unfiltered),
        // The two figures a dashboard cannot derive from `counts`. It used to walk
        // the whole collection for them — up to twenty pages of a hundred rows to
        // answer a home screen — and both are single predicates. A client that has
        // to page a collection in order to count it is always one page short of
        // the truth past that.
        this.prisma.application.count({
          where: {
            ...unfiltered,
            status: { in: ACTIVE_APPLICATION_STATUSES },
            viewedAt: null,
          },
        }),
        this.prisma.application.count({
          where: {
            ...unfiltered,
            // A withdrawn application was pulled back by its author, so it can
            // never be answered: leaving it in the denominator turned a
            // deliberate withdrawal into a mark against the practice.
            status: { not: "WITHDRAWN" },
            respondedAt: { not: null },
          },
        }),
      ]);

    const listingIds = [...new Set(data.map((row) => row.listingId))];
    const applicationIds = data.map((row) => row.id);
    const [activeApplicationCounts, activePlacementCounts, withdrawals] =
      await Promise.all([
        this.prisma.application.groupBy({
          by: ["listingId"],
          where: {
            listingId: { in: listingIds },
            status: { in: ACTIVE_APPLICATION_STATUSES },
          },
          _count: { _all: true },
        }),
        this.prisma.placement.groupBy({
          by: ["listingId"],
          where: { listingId: { in: listingIds }, status: "ACTIVE" },
          _count: { _all: true },
        }),
        this.prisma.applicationEvent.findMany({
          where: {
            applicationId: { in: applicationIds },
            command: "WITHDRAW",
          },
          orderBy: { version: "desc" },
          select: { applicationId: true, payload: true },
        }),
      ]);
    const activeByListing = new Map(
      activeApplicationCounts.map((entry) => [
        entry.listingId,
        entry._count._all,
      ]),
    );
    const placementsByListing = new Map(
      activePlacementCounts.map((entry) => [
        entry.listingId,
        entry._count._all,
      ]),
    );
    const withdrawnFrom = new Map<string, ApplicationStatus>();
    for (const event of withdrawals) {
      if (withdrawnFrom.has(event.applicationId)) continue;
      const previous = previousStatusOf(event.payload);
      if (previous) withdrawnFrom.set(event.applicationId, previous);
    }

    return {
      data: data.map((row) => ({
        ...toApplicationDto(row),
        availableActions: availableActions(
          {
            id: row.id,
            listingId: row.listingId,
            status: row.status,
            placement: row.placement
              ? {
                  id: row.placement.id,
                  active: row.placement.status === "ACTIVE",
                }
              : null,
            withdrawnFrom: withdrawnFrom.get(row.id) ?? null,
          },
          "CANDIDATE",
          {
            listing: {
              id: row.listing.id,
              status: row.listing.status,
              closedAt: row.listing.closedAt,
              cancelledAt: row.listing.cancelledAt,
              activeApplications: activeByListing.get(row.listingId) ?? 0,
              maxApplications: row.listing.maxApplications,
              activePlacement:
                (placementsByListing.get(row.listingId) ?? 0) > 0,
            },
            siblings: [],
            rejectedByPlacement: [],
          },
        ),
      })),
      meta: {
        ...paginationMeta(total, page, limit),
        counts,
        bucketCounts,
        unseenOpenCount,
        respondedCount,
      },
    };
  }

  private async assertAccess(id: string, userId: string) {
    const application = await this.prisma.application.findUnique({
      where: { id },
      include: {
        listing: { include: { practice: true } },
        applicant: { include: { user: true } },
        placement: true,
      },
    });

    if (!application) {
      throw new NotFoundException(`Application ${id} not found`);
    }

    const profile = await getOwnedProfile(this.prisma, userId);

    const isApplicant = application.applicantId === profile.id;
    const isOwner = application.listing.createdById === profile.id;

    if (!isApplicant && !isOwner) {
      throw new NotFoundException(`Application ${id} not found`);
    }

    return {
      application,
      profile,
      listing: application.listing,
      isApplicant,
      isOwner,
    };
  }

  async findOne(id: string, userId: string) {
    const { application, isOwner } = await this.assertAccess(id, userId);
    const actor: ApplicationActor = isOwner ? "PRACTICE" : "CANDIDATE";
    const withdrawal =
      actor === "CANDIDATE"
        ? await this.prisma.applicationEvent.findFirst({
            where: { applicationId: id, command: "WITHDRAW" },
            orderBy: { version: "desc" },
            select: { payload: true },
          })
        : null;
    const [activeApplications, activePlacements] = await Promise.all([
      this.prisma.application.count({
        where: {
          listingId: application.listingId,
          status: { in: ACTIVE_APPLICATION_STATUSES },
        },
      }),
      this.prisma.placement.count({
        where: { listingId: application.listingId, status: "ACTIVE" },
      }),
    ]);

    return {
      ...toApplicationDto(application),
      availableActions: availableActions(
        {
          id: application.id,
          listingId: application.listingId,
          status: application.status,
          placement: application.placement
            ? {
                id: application.placement.id,
                active: application.placement.status === "ACTIVE",
              }
            : null,
          withdrawnFrom: previousStatusOf(withdrawal?.payload),
        },
        actor,
        {
          listing: {
            id: application.listing.id,
            status: application.listing.status,
            closedAt: application.listing.closedAt,
            cancelledAt: application.listing.cancelledAt,
            activeApplications,
            maxApplications: application.listing.maxApplications,
            activePlacement: activePlacements > 0,
          },
          siblings: [],
          rejectedByPlacement: [],
        },
      ),
    };
  }

  async findEvents(id: string, userId: string) {
    await this.assertAccess(id, userId);

    const events = await this.prisma.applicationEvent.findMany({
      where: { applicationId: id },
      orderBy: { createdAt: "asc" },
    });

    return events.map((event) => ({
      id: event.id,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      actor: event.actor,
      reason: event.reason,
      createdAt: event.createdAt.toISOString(),
    }));
  }

  async markAsViewed(id: string, userId: string) {
    const { application, isOwner } = await this.assertAccess(id, userId);

    if (!isOwner) {
      throw new ForbiddenException();
    }

    if (application.viewedAt) {
      return toApplicationDto(application);
    }

    const updated = await this.prisma.application.update({
      where: { id },
      data: { viewedAt: new Date() },
    });

    return toApplicationDto(updated);
  }

  /**
   * Writes the message a pending application carries, and nothing else.
   *
   * The check on the row's status answers for the ordinary case, but it answers
   * from a read that happened before the write: between the two, the practice
   * on the other side may have already answered the application. The status in
   * the `update`'s `where` lets the write carry the check itself, so the condition is evaluated over
   * the row at commit time — a late edit cannot land on a decision, and a
   * candidate whose application was answered while they typed gets the refusal
   * rather than a message nobody will read.
   */
  async update(id: string, userId: string, dto: UpdateApplicationDto) {
    const { application, isApplicant } = await this.assertAccess(id, userId);

    if (!isApplicant) {
      throw new ForbiddenException();
    }

    if (application.status !== "PENDING") {
      throw refusal(
        REFUSAL_CODES.applicationNotPending,
        "Only pending applications can be edited",
      );
    }

    try {
      const updated = await this.prisma.application.update({
        where: { id, status: "PENDING" },
        data: { message: dto.message },
      });
      return toApplicationDto(updated);
    } catch (error) {
      if (isRecordNotFound(error)) {
        throw refusal(
          REFUSAL_CODES.applicationNotPending,
          "Only pending applications can be edited",
        );
      }
      throw error;
    }
  }

  /**
   * Shortlists a pending application for its listing's owner.
   *
   * Like the edit above, this write carries its own check rather than trusting
   * the read that authorized it — but here the stakes are not a message, they
   * are the lifecycle the decision paths share. `accept` settles in one
   * serializable transaction the whole listing belongs to: it flips the row to
   * ACCEPTED, rejects the candidate's siblings and fills the listing. That
   * ordering is safe for them because it happens atomically; a bare `update`
   * from this path is not — a shortlist committed after an accept would drag
   * an ACCEPTED row back to SHORTLISTED, respond with the answer's own stamp
   * gone, and leave a re-opened candidate on a listing the console already
   * reports as filled.
   */
  async shortlist(id: string, userId: string) {
    return toApplicationDto(
      await this.runCommand(
        id,
        userId,
        "isOwner",
        { type: "SHORTLIST" },
        "PRACTICE",
      ),
    );
  }

  /**
   * Loads an application and settles who is allowed to decide on it, with one
   * rule for the answer.
   *
   * Two statuses, because they answer different questions. A caller who is
   * neither the applicant nor the listing's owner is told the application does
   * not exist: they have no business knowing that it does. A caller who *is* one
   * of the two, but is not the one whose turn it is, is told 403 — they already
   * know the application exists, since it is theirs.
   *
   * The rule was written out in `reject` and `withdraw` and re-derived in
   * `accept`, which folded the two cases together and answered 404 to an applicant
   * asking to accept their own application — the one caller who plainly knew it
   * was there. `REFUSAL_CODES.applicationNotListingOwner` was written for the
   * answer and never used.
   */
  private async loadForDecision(
    tx: Prisma.TransactionClient,
    id: string,
    userId: string,
    required: "isOwner" | "isApplicant",
  ) {
    const application = await tx.application.findUnique({ where: { id } });
    if (!application) {
      throw new NotFoundException(`Application ${id} not found`);
    }

    const profileId = await getOwnedProfileId(tx, userId);

    const listing = await tx.replacementListing.findUnique({
      where: { id: application.listingId },
    });

    const isOwner = listing?.createdById === profileId;
    const isApplicant = application.applicantId === profileId;

    if (!isOwner && !isApplicant) {
      throw new NotFoundException(`Application ${id} not found`);
    }
    if (required === "isOwner" && !isOwner) {
      throw new ForbiddenException();
    }
    if (required === "isApplicant" && !isApplicant) {
      throw new ForbiddenException();
    }

    return { application, listing, isOwner, isApplicant };
  }

  async accept(id: string, userId: string) {
    return toApplicationDto(
      await this.runCommand(
        id,
        userId,
        "isOwner",
        { type: "ACCEPT" },
        "PRACTICE",
      ),
    );
  }

  async reject(id: string, userId: string, dto: RejectApplicationDto) {
    return toApplicationDto(
      await this.runCommand(
        id,
        userId,
        "isOwner",
        { type: "REJECT", reason: dto.rejectionReason },
        "PRACTICE",
      ),
    );
  }

  async reopen(id: string, userId: string) {
    return toApplicationDto(
      await this.runCommand(
        id,
        userId,
        "isOwner",
        { type: "REOPEN" },
        "PRACTICE",
      ),
    );
  }

  async withdraw(id: string, userId: string, dto: WithdrawApplicationDto) {
    return toApplicationDto(
      await this.runCommand(
        id,
        userId,
        "isApplicant",
        { type: "WITHDRAW", reason: dto.withdrawnReason },
        "CANDIDATE",
      ),
    );
  }

  async cancelWithdrawal(id: string, userId: string) {
    return toApplicationDto(
      await this.runCommand(
        id,
        userId,
        "isApplicant",
        { type: "CANCEL_WITHDRAWAL" },
        "CANDIDATE",
      ),
    );
  }

  async cancelPlacement(id: string, userId: string, dto: CancelPlacementDto) {
    return toApplicationDto(
      await this.runCommand(
        id,
        userId,
        "isOwner",
        { type: "CANCEL_PLACEMENT", reason: dto.reason },
        "PRACTICE",
      ),
    );
  }

  private runCommand(
    id: string,
    userId: string,
    required: "isOwner" | "isApplicant",
    command: Command,
    actor: ApplicationActor,
  ) {
    return runSerializableTransaction(this.prisma, async (tx) => {
      const { application } = await this.loadForDecision(
        tx,
        id,
        userId,
        required,
      );
      return this.executeCommand(tx, application, command, actor);
    });
  }

  private async executeCommand(
    tx: Prisma.TransactionClient,
    application: {
      id: string;
      listingId: string;
      status: ApplicationStatus;
      applicantId: string;
    },
    command: Command,
    actor: ApplicationActor,
  ) {
    const commandId = randomUUID();

    const listing = await tx.replacementListing.findUnique({
      where: { id: application.listingId },
    });
    if (!listing) {
      throw new NotFoundException(`Application ${application.id} not found`);
    }

    const placement = await tx.placement.findUnique({
      where: { applicationId: application.id },
    });
    const withdrawal = await tx.applicationEvent.findFirst({
      where: { applicationId: application.id, command: "WITHDRAW" },
      orderBy: { version: "desc" },
      select: { payload: true },
    });
    const siblings = await tx.application.findMany({
      where: {
        listingId: application.listingId,
        id: { not: application.id },
        status: { in: ACTIVE_APPLICATION_STATUSES },
      },
      select: { id: true, status: true },
    });
    const activeApplications = await tx.application.count({
      where: {
        listingId: application.listingId,
        status: { in: ACTIVE_APPLICATION_STATUSES },
      },
    });
    const activePlacements = await tx.placement.count({
      where: { listingId: application.listingId, status: "ACTIVE" },
    });
    const rejectedByPlacement = placement
      ? await rejectedByPlacementEvents(tx, application.listingId, placement.id)
      : [];

    const context: DecisionContext = {
      listing: {
        id: listing.id,
        status: listing.status,
        closedAt: listing.closedAt,
        cancelledAt: listing.cancelledAt,
        activeApplications,
        maxApplications: listing.maxApplications,
        activePlacement: activePlacements > 0,
      },
      siblings,
      rejectedByPlacement,
      placementId: randomUUID(),
    };
    const view: ApplicationView = {
      id: application.id,
      listingId: application.listingId,
      status: application.status,
      placement: placement
        ? { id: placement.id, active: placement.status === "ACTIVE" }
        : null,
      withdrawnFrom: previousStatusOf(withdrawal?.payload),
    };

    const outcome = decide(view, command, actor, context);
    if (!outcome.ok) {
      throw refusalFor(outcome.refusal);
    }

    const decision = outcome.decision;
    const now = new Date();

    if (decision.createPlacement) {
      try {
        await tx.placement.create({
          data: {
            id: decision.createPlacement.id,
            applicationId: decision.createPlacement.applicationId,
            listingId: decision.createPlacement.listingId,
            status: "ACTIVE",
            acceptedAt: now,
          },
        });
      } catch (error) {
        if (isUniqueConstraint(error)) {
          throw refusalFor("LISTING_NOT_ACCEPTING");
        }
        throw error;
      }
    }
    if (decision.cancelPlacement) {
      await tx.placement.update({
        where: { id: decision.cancelPlacement.id },
        data: {
          status: "CANCELLED",
          cancelledAt: now,
          cancelReason: decision.cancelPlacement.reason || null,
        },
      });
    }

    let settled: Awaited<ReturnType<typeof tx.application.update>> | null =
      null;

    for (const [index, planned] of decision.events.entries()) {
      try {
        await recordApplicationEvent(tx, {
          applicationId: planned.applicationId,
          command: planned.command,
          fromStatus: planned.fromStatus,
          toStatus: planned.toStatus,
          actor: planned.actor,
          decisionSource: planned.decisionSource,
          reason: planned.reason,
          payload: planned.payload,
          commandId:
            index === 0
              ? commandId
              : `${commandId}:${planned.applicationId}:${planned.command}`,
        });
      } catch (error) {
        if (isUniqueConstraint(error)) {
          throw refusalFor(commandRefusal(command.type));
        }
        throw error;
      }
      try {
        const row = await tx.application.update({
          where: {
            id: planned.applicationId,
            ...(planned.fromStatus ? { status: planned.fromStatus } : {}),
          },
          data: projectionOf(planned, now),
        });
        if (planned.applicationId === application.id) {
          settled = row;
        }
      } catch (error) {
        if (isRecordNotFound(error)) {
          throw refusalFor(commandRefusal(command.type));
        }
        throw error;
      }
    }

    if (decision.recountListing) {
      await recalcListingStatus(tx, application.listingId);
    }

    return (
      settled ??
      tx.application.findUniqueOrThrow({ where: { id: application.id } })
    );
  }
}

function previousStatusOf(
  payload: Prisma.JsonValue | undefined,
): ApplicationStatus | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const value = (payload as Record<string, unknown>).previousStatus;
  return typeof value === "string" ? (value as ApplicationStatus) : null;
}

async function rejectedByPlacementEvents(
  tx: Prisma.TransactionClient,
  listingId: string,
  placementId: string,
): Promise<RejectedSiblingView[]> {
  const events = await tx.applicationEvent.findMany({
    where: {
      command: "REJECTED_BY_PLACEMENT",
      application: { listingId },
    },
    orderBy: { version: "asc" },
    select: { applicationId: true, payload: true },
  });

  const restored = new Map<string, ApplicationStatus>();
  for (const event of events) {
    const payload = event.payload as { placementId?: string } | null;
    const previousStatus = previousStatusOf(event.payload);
    if (payload?.placementId === placementId && previousStatus) {
      restored.set(event.applicationId, previousStatus);
    }
  }

  return [...restored].map(([id, previousStatus]) => ({
    id,
    previousStatus,
  }));
}

function commandRefusal(type: Command["type"]): DecisionRefusal {
  switch (type) {
    case "SHORTLIST":
      return "NOT_SHORTLISTABLE";
    case "ACCEPT":
    case "CANCEL_PLACEMENT":
      return "NOT_ACCEPTABLE";
    case "REJECT":
      return "NOT_REJECTABLE";
    case "WITHDRAW":
    case "CANCEL_WITHDRAWAL":
      return "NOT_WITHDRAWABLE";
    case "REOPEN":
      return "NOT_REOPENABLE";
  }
}

function refusalFor(code: DecisionRefusal): Error {
  switch (code) {
    case "NOT_AUTHORIZED":
      return new ForbiddenException();
    case "NOT_SHORTLISTABLE":
      return refusal(
        REFUSAL_CODES.applicationNotShortlistable,
        "Only pending applications can be shortlisted",
      );
    case "NOT_ACCEPTABLE":
      return refusal(
        REFUSAL_CODES.applicationNotAcceptable,
        "This application cannot be accepted",
      );
    case "NOT_REJECTABLE":
      return refusal(
        REFUSAL_CODES.applicationNotRejectable,
        "This application cannot be rejected",
      );
    case "NOT_WITHDRAWABLE":
      return refusal(
        REFUSAL_CODES.applicationNotWithdrawable,
        "This application cannot be withdrawn",
      );
    case "NOT_REOPENABLE":
      return refusal(
        REFUSAL_CODES.applicationNotReopenable,
        "Only a rejected or shortlisted application can be reopened",
      );
    case "LISTING_NOT_ACCEPTING":
      return refusal(
        REFUSAL_CODES.applicationListingNotAccepting,
        "This listing can no longer accept an application",
      );
    case "LISTING_ENDED":
      return refusal(
        REFUSAL_CODES.applicationListingEnded,
        "This listing is no longer open, so its applications can no longer be changed",
      );
  }
}

function projectionOf(
  event: PlannedEvent,
  now: Date,
): Prisma.ApplicationUpdateInput {
  return {
    status: event.toStatus,
    decisionSource: event.decisionSource ?? null,
    rejectionReason:
      event.toStatus === "REJECTED" ? (event.reason ?? null) : null,
    withdrawnReason:
      event.toStatus === "WITHDRAWN" ? (event.reason ?? null) : null,
    ...(event.toStatus === "PENDING" ? { respondedAt: null } : {}),
    ...(event.toStatus === "SHORTLISTED" ||
    event.toStatus === "ACCEPTED" ||
    event.toStatus === "REJECTED"
      ? { respondedAt: now }
      : {}),
  };
}

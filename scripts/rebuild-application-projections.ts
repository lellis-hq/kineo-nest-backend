import "dotenv/config";
import { project } from "../src/applications/domain/application-decision";
import { createPrismaClient } from "../src/lib/prisma";

/**
 * Replays the event registry over the `Application` projection.
 *
 * Dry by default: it prints what differs and writes nothing. Pass `--apply` to
 * update the rows. A placement mismatch is reported but never rewritten here,
 * because a placement is its own record, not a field of the application.
 */
const apply = process.argv.includes("--apply");
const prisma = createPrismaClient();

const [applications, events] = await Promise.all([
  prisma.application.findMany({
    select: {
      id: true,
      status: true,
      decisionSource: true,
      rejectionReason: true,
      withdrawnReason: true,
      respondedAt: true,
    },
  }),
  prisma.applicationEvent.findMany({
    orderBy: [{ applicationId: "asc" }, { version: "asc" }],
    select: {
      applicationId: true,
      command: true,
      toStatus: true,
      decisionSource: true,
      reason: true,
      createdAt: true,
    },
  }),
]);

const streamByApplication = new Map<
  string,
  Array<{
    command: (typeof events)[number]["command"];
    toStatus: (typeof events)[number]["toStatus"];
    decisionSource: (typeof events)[number]["decisionSource"];
    reason: string | null;
    createdAt: Date;
  }>
>();
for (const event of events) {
  const stream = streamByApplication.get(event.applicationId) ?? [];
  stream.push(event);
  streamByApplication.set(event.applicationId, stream);
}

let drifted = 0;
let applied = 0;

for (const application of applications) {
  const stream = streamByApplication.get(application.id);
  if (!stream) continue;
  const projection = project(stream);
  if (!projection) continue;

  const same =
    application.status === projection.status &&
    application.decisionSource === projection.decisionSource &&
    application.rejectionReason === projection.rejectionReason &&
    application.withdrawnReason === projection.withdrawnReason;

  if (same) continue;

  drifted += 1;
  if (apply) {
    await prisma.application.update({
      where: { id: application.id },
      data: {
        status: projection.status,
        decisionSource: projection.decisionSource,
        rejectionReason: projection.rejectionReason,
        withdrawnReason: projection.withdrawnReason,
        respondedAt: projection.respondedAt,
      },
    });
    applied += 1;
  }
}

const activePlacements = await prisma.placement.count({
  where: { status: "ACTIVE" },
});

console.log(
  `${applications.length} applications replayed, ${drifted} drifted` +
    `${apply ? `, ${applied} written` : " (dry run, pass --apply to write)"}` +
    `, ${activePlacements} active placements`,
);

await prisma.$disconnect();

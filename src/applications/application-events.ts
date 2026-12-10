import { randomUUID } from "node:crypto";
import type { Prisma } from "../generated/prisma/client";
import type {
  ApplicationActor,
  ApplicationCommand,
  ApplicationStatus,
  DecisionSource,
} from "../generated/prisma/enums";

export interface ApplicationEventInput {
  applicationId: string;
  command: ApplicationCommand;
  fromStatus: ApplicationStatus | null;
  toStatus: ApplicationStatus;
  actor: ApplicationActor;
  decisionSource?: DecisionSource | null;
  reason?: string | null;
  payload?: Record<string, unknown> | null;
  commandId?: string;
  createdAt?: Date;
}

type ApplicationEventClient = Pick<
  Prisma.TransactionClient,
  "applicationEvent"
>;

function eventData(
  input: ApplicationEventInput,
  version: number,
  commandId: string,
) {
  return {
    applicationId: input.applicationId,
    version,
    command: input.command,
    fromStatus: input.fromStatus,
    toStatus: input.toStatus,
    actor: input.actor,
    decisionSource: input.decisionSource ?? null,
    reason: input.reason ?? null,
    payload: input.payload
      ? (input.payload as Prisma.InputJsonValue)
      : undefined,
    commandId,
    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
  };
}

export async function recordApplicationEvent(
  tx: ApplicationEventClient,
  input: ApplicationEventInput,
) {
  const last = await tx.applicationEvent.aggregate({
    where: { applicationId: input.applicationId },
    _max: { version: true },
  });

  return tx.applicationEvent.create({
    data: eventData(
      input,
      (last._max.version ?? 0) + 1,
      input.commandId ?? randomUUID(),
    ),
  });
}

export async function recordApplicationEvents(
  tx: ApplicationEventClient,
  inputs: ApplicationEventInput[],
) {
  if (inputs.length === 0) {
    return { count: 0 };
  }

  const applicationIds = [
    ...new Set(inputs.map((input) => input.applicationId)),
  ];
  const maxima = await tx.applicationEvent.groupBy({
    by: ["applicationId"],
    where: { applicationId: { in: applicationIds } },
    _max: { version: true },
  });
  const versions = new Map(
    maxima.map((entry) => [entry.applicationId, entry._max.version ?? 0]),
  );

  return tx.applicationEvent.createMany({
    data: inputs.map((input) => {
      const version = (versions.get(input.applicationId) ?? 0) + 1;
      versions.set(input.applicationId, version);
      return eventData(input, version, input.commandId ?? randomUUID());
    }),
  });
}

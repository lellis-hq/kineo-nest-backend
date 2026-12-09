import type { Prisma } from "../generated/prisma/client";
import type {
  ApplicationActor,
  ApplicationStatus,
  DecisionSource,
} from "../generated/prisma/enums";

export interface ApplicationEventInput {
  applicationId: string;
  fromStatus: ApplicationStatus | null;
  toStatus: ApplicationStatus;
  actor: ApplicationActor;
  decisionSource?: DecisionSource | null;
  reason?: string | null;
  createdAt?: Date;
}

type ApplicationEventClient = Pick<
  Prisma.TransactionClient,
  "applicationEvent"
>;

export function recordApplicationEvent(
  tx: ApplicationEventClient,
  input: ApplicationEventInput,
) {
  return tx.applicationEvent.create({
    data: {
      applicationId: input.applicationId,
      fromStatus: input.fromStatus,
      toStatus: input.toStatus,
      actor: input.actor,
      decisionSource: input.decisionSource ?? null,
      reason: input.reason ?? null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    },
  });
}

export function recordApplicationEvents(
  tx: ApplicationEventClient,
  inputs: ApplicationEventInput[],
) {
  if (inputs.length === 0) {
    return Promise.resolve({ count: 0 });
  }
  return tx.applicationEvent.createMany({
    data: inputs.map((input) => ({
      applicationId: input.applicationId,
      fromStatus: input.fromStatus,
      toStatus: input.toStatus,
      actor: input.actor,
      decisionSource: input.decisionSource ?? null,
      reason: input.reason ?? null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    })),
  });
}

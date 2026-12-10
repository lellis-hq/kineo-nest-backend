import { describe, expect, mock, test } from "bun:test";
import { IdempotencyPruneService } from "./idempotency-prune.service";
import type { PrismaIdempotencyStore } from "./prisma-idempotency.store";

describe("IdempotencyPruneService", () => {
  test("prunes the expired records of its store", async () => {
    const prune = mock(async () => 2);
    const service = new IdempotencyPruneService({
      prune,
    } as unknown as PrismaIdempotencyStore);

    await service.prune();

    expect(prune).toHaveBeenCalledTimes(1);
  });
});

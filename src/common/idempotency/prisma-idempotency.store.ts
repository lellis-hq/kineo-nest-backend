import { Injectable } from "@nestjs/common";
import {
  type IdempotencyAcquireResult,
  IdempotencyStorage,
  type IdempotencyStore,
  type IdempotencyStoredPayload,
} from "@nestjs/idempotency";
import { createHash } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma.service";

const MAX_ACQUIRE_ATTEMPTS = 5;

function hashOf(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

@Injectable()
export class PrismaIdempotencyStore implements IdempotencyStore {
  constructor(
    private readonly prisma: PrismaService,
    storage: IdempotencyStorage,
  ) {
    storage.registerSource(this);
  }

  async acquire(
    key: string,
    owner: string,
    fingerprint: string,
    lockTtl: number,
  ): Promise<IdempotencyAcquireResult> {
    const keyHash = hashOf(key);

    for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt += 1) {
      const now = Date.now();
      const taken = await this.prisma.$queryRaw<Array<{ keyHash: string }>>`
        INSERT INTO "idempotency_key" ("keyHash", "key", "fingerprint", "owner", "response", "expiresAt")
        VALUES (${keyHash}, ${key}, ${fingerprint}, ${owner}, NULL, ${BigInt(now + lockTtl)})
        ON CONFLICT ("keyHash") DO UPDATE
          SET "fingerprint" = EXCLUDED."fingerprint",
              "owner" = EXCLUDED."owner",
              "response" = NULL,
              "expiresAt" = EXCLUDED."expiresAt"
          WHERE "idempotency_key"."expiresAt" <= ${BigInt(now)}
        RETURNING "keyHash"
      `;
      if (taken.length > 0) {
        return { state: "acquired" };
      }

      const row = await this.prisma.idempotencyKey.findUnique({
        where: { keyHash },
      });
      if (row && Number(row.expiresAt) > now) {
        return row.response === null
          ? { state: "in-flight", fingerprint: row.fingerprint }
          : {
              state: "completed",
              fingerprint: row.fingerprint,
              response: row.response as unknown as IdempotencyStoredPayload,
            };
      }
    }

    throw new Error(
      `The idempotency record for "${key}" kept changing; try again`,
    );
  }

  async complete(
    key: string,
    owner: string,
    response: IdempotencyStoredPayload,
    ttl: number,
  ): Promise<boolean> {
    const now = Date.now();
    const result = await this.prisma.idempotencyKey.updateMany({
      where: {
        keyHash: hashOf(key),
        owner,
        expiresAt: { gt: BigInt(now) },
      },
      data: {
        owner: null,
        response: response as unknown as Prisma.InputJsonValue,
        expiresAt: BigInt(now + ttl),
      },
    });
    return result.count === 1;
  }

  async release(key: string, owner: string): Promise<boolean> {
    const result = await this.prisma.idempotencyKey.deleteMany({
      where: {
        keyHash: hashOf(key),
        owner,
        expiresAt: { gt: BigInt(Date.now()) },
      },
    });
    return result.count === 1;
  }

  async extend(
    key: string,
    owner: string,
    lockTtl: number,
  ): Promise<boolean> {
    const now = Date.now();
    const result = await this.prisma.idempotencyKey.updateMany({
      where: {
        keyHash: hashOf(key),
        owner,
        expiresAt: { gt: BigInt(now) },
      },
      data: { expiresAt: BigInt(now + lockTtl) },
    });
    return result.count === 1;
  }

  async prune(): Promise<number> {
    const result = await this.prisma.idempotencyKey.deleteMany({
      where: { expiresAt: { lte: BigInt(Date.now()) } },
    });
    return result.count;
  }
}

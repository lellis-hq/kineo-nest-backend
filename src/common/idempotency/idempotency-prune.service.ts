import { Injectable } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { PrismaIdempotencyStore } from "./prisma-idempotency.store";

const ONE_HOUR = 60 * 60 * 1000;

@Injectable()
export class IdempotencyPruneService {
  constructor(private readonly store: PrismaIdempotencyStore) {}

  @Interval(ONE_HOUR)
  async prune() {
    await this.store.prune();
  }
}

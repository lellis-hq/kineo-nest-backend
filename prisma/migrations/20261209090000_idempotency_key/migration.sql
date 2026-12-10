CREATE TABLE "idempotency_key" (
    "keyHash" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "owner" TEXT,
    "response" JSON,
    "expiresAt" BIGINT NOT NULL,

    CONSTRAINT "idempotency_key_pkey" PRIMARY KEY ("keyHash")
);

CREATE INDEX "idempotency_key_expiresAt_idx" ON "idempotency_key"("expiresAt");

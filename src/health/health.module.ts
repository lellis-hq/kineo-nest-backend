import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller";

// PrismaService comes from the global PrismaModule, imported once by AppModule.
@Module({
  controllers: [HealthController],
})
export class HealthModule {}

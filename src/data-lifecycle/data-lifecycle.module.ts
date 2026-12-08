import { Module } from "@nestjs/common";
import { DataLifecycleService } from "./data-lifecycle.service";

// PrismaService comes from the global PrismaModule, imported once by AppModule.
@Module({
  providers: [DataLifecycleService],
})
export class DataLifecycleModule {}

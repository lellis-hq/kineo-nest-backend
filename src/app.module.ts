import { Module, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { APP_FILTER, APP_GUARD, APP_PIPE, Reflector } from "@nestjs/core";
import { IdempotencyModule } from "@nestjs/idempotency";
import { ScheduleModule } from "@nestjs/schedule";
import { StorageModule } from "@nestjs/storage";
import { ThrottlerModule } from "@nestjs/throttler";
import { AuthModule } from "@thallesp/nestjs-better-auth";
import { ZodSerializerInterceptor, ZodValidationPipe } from "nestjs-zod";
import { AccountDeletionModule } from "./account-deletion/account-deletion.module";
import { AppController } from "./app.controller";
import { ApplicationsModule } from "./applications/applications.module";
import { HttpExceptionFilter } from "./common/filters/http-exception/http-exception.filter";
import { TokenAwareThrottlerGuard } from "./common/guards/token-aware-throttler.guard";
import { IdempotencyPruneService } from "./common/idempotency/idempotency-prune.service";
import { PrismaIdempotencyStore } from "./common/idempotency/prisma-idempotency.store";
import { throttlerModuleOptions } from "./common/throttle";
import configuration, { envValidationSchema } from "./config/configuration";
import { DataLifecycleModule } from "./data-lifecycle/data-lifecycle.module";
import { FilesModule } from "./files/files.module";
import { createStorageOptions } from "./files/storage/storage.config";
import { HealthModule } from "./health/health.module";
import {
  type ConfigGetter,
  createAuth,
  readAuthEnvFromConfig,
} from "./lib/auth";
import { closeAuthRateLimitStorage } from "./lib/auth/rate-limit-redis";
import { PracticesModule } from "./practices/practices.module";
import { PrismaModule } from "./prisma.module";
import { PrismaService } from "./prisma.service";
import { ProfileModule } from "./profile/profile.module";
import { ReplacementlistingsModule } from "./replacementlistings/replacementlistings.module";

/** The request body ceiling, shared by the JSON and the form parser. */
const BODY_LIMIT = "100kb";

/**
 * The life of the better-auth connection to Redis.
 *
 * The rate-limit storage is built inside `createAuth` and handed there as
 * configuration, so nothing else in the container holds the object that ought
 * to call its own `.close()` — which is why the graceful-shutdown path hung up
 * only where `process.exit` cut it short. The hook does it, and it is registered
 * as a plain provider so `app.close()` reaches it in tests as on a signal.
 */
class AuthRateLimitShutdown implements OnApplicationShutdown {
  onApplicationShutdown() {
    return closeAuthRateLimitStorage();
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Reading process.env is slow, and the throttler and the email guard read
      // configuration on every request. Caching the lookups is what the
      // configuration guide recommends once ConfigService is on a hot path.
      cache: true,
      load: [configuration],
      validationSchema: envValidationSchema,
    }),
    ScheduleModule.forRoot(),
    StorageModule.forRootAsync({
      inject: [ConfigService],
      useFactory: createStorageOptions,
    }),
    PrismaModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService, Reflector],
      useFactory: throttlerModuleOptions,
    }),
    AuthModule.forRootAsync({
      imports: [ConfigModule],
      // The PrismaService this application serves every other read and write
      // from goes to better-auth too. It builds its own PrismaClient if none is
      // handed it, so omitting the injection here meant three clients in one
      // process — the app's, the middleware this creates, and one more the
      // standalone factory below would hold in reserve — three pools against
      // the database's `max_connections`, grown N times by N replicas, and
      // three logging configurations where one is configured. One client: the
      // PrismaModule instance, exported globally.
      inject: [ConfigService, PrismaService],
      useFactory: (config: ConfigService, prisma: PrismaService) => ({
        auth: createAuth(
          readAuthEnvFromConfig(config as unknown as ConfigGetter),
          prisma,
        ),
        // Nest's own body parser is off, so this module mounts the parsers. It
        // defaults to 100kb; stating it here makes the ceiling belong to the
        // repository rather than to the library's default.
        bodyParser: {
          json: { limit: BODY_LIMIT },
          urlencoded: { limit: BODY_LIMIT, extended: true },
        },
      }),
    }),
    AccountDeletionModule,
    ProfileModule,
    PracticesModule,
    ReplacementlistingsModule,
    ApplicationsModule,
    DataLifecycleModule,
    FilesModule,
    HealthModule,
    IdempotencyModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const keys = config.get<string[]>("idempotency.keys", []);
        return {
          scope: (req: { session?: { user?: { id?: string } } | null }) =>
            req.session?.user?.id ?? "anonymous",
          ...(keys.length > 0 ? { encryption: { keys } } : {}),
        };
      },
    }),
  ],
  controllers: [AppController],
  providers: [
    // Registered as themselves first, then bound through `useExisting`.
    // A `useClass` binding hides the instance behind the APP_* token, so a
    // testing module can only override the token, never the class - the
    // documented way to replace a globally registered enhancer is
    // `overrideProvider(TheClass)` against a `useExisting` binding.
    ZodValidationPipe,
    ZodSerializerInterceptor,
    TokenAwareThrottlerGuard,
    HttpExceptionFilter,
    AuthRateLimitShutdown,
    PrismaIdempotencyStore,
    IdempotencyPruneService,
    { provide: APP_PIPE, useExisting: ZodValidationPipe },
    { provide: APP_GUARD, useExisting: TokenAwareThrottlerGuard },
    { provide: APP_FILTER, useExisting: HttpExceptionFilter },
  ],
})
export class AppModule {}

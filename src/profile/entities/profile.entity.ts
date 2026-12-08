import { z } from "zod";
import { PaginationMetaSchema } from "../../common/pagination";
import { createZodDto } from "../../common/zod-dto";
import {
  AvailabilityStatus,
  ClinicalAct,
  ProfileType,
  Specialty,
} from "../../generated/prisma/enums";

export const ProfileSchema = z.object({
  id: z.string(),
  userId: z.string(),
  rppsNumber: z.string().nullable(),
  specialty: z.enum(Specialty),
  profileType: z.enum(ProfileType),
  verified: z.boolean(),
  isPublic: z.boolean(),
  city: z.string().nullable(),
  cityCodeInsee: z.string().nullable(),
  postalCode: z.string().nullable(),
  departmentCode: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  phone: z.string().nullable(),
  bio: z.string().nullable(),
  availabilityStatus: z.enum(AvailabilityStatus),
  availableFrom: z.iso.datetime().nullable(),
  radiusKm: z.number().int().nullable(),
  minRetrocession: z.number().int().nullable(),
  clinicalActs: z.array(z.enum(ClinicalAct)),
  software: z.array(z.string()),
  imagingEquipment: z.array(z.string()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export class Profile extends createZodDto(ProfileSchema) {}

export const PublicProfileSchema = ProfileSchema.omit({
  rppsNumber: true,
  userId: true,
  phone: true,
});

export class PublicProfile extends createZodDto(PublicProfileSchema) {}

export const PaginatedPublicProfilesSchema = z.object({
  data: z.array(PublicProfileSchema),
  meta: PaginationMetaSchema.extend({}),
});

export class PaginatedPublicProfiles extends createZodDto(
  PaginatedPublicProfilesSchema,
) {}

import { z } from "zod";
import { geoCodesAgree, geoWriteFields } from "../../common/validation/geo";
import { latLongsPaired } from "../../common/validation/lat-long";
import { CITY_LABEL_REGEX } from "../../common/validation/text";
import { createZodDto } from "../../common/zod-dto";
import {
  AvailabilityStatus,
  ClinicalAct,
  ProfileType,
  Specialty,
} from "../../generated/prisma/enums";

export const CreateProfileObjectSchema = z
  .object({
    specialty: z.enum(Specialty).describe("Medical specialty of the profile"),
    profileType: z
      .enum(ProfileType)
      .describe("Status: installed doctor, replacement doctor, or both"),
    rppsNumber: z
      .string()
      .trim()
      .max(50)
      .transform((value) => value.replace(/[\s.\-]/g, ""))
      .pipe(z.string().regex(/^\d{11}$/))
      .optional()
      .describe(
        "11-digit RPPS number of the healthcare professional (spaces, dots and dashes are accepted)",
      ),
    city: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(
        CITY_LABEL_REGEX,
        "City must contain only letters, digits, spaces, hyphens or apostrophes",
      )
      .optional()
      .describe("Main city label; the stable code is cityCodeInsee"),
    ...geoWriteFields,
    latitude: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe("Latitude of the main practice location"),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe("Longitude of the main practice location"),
    isPublic: z
      .boolean()
      .optional()
      .describe("Whether the profile is visible in the public directory"),
    phone: z
      .string()
      .trim()
      .min(6)
      .max(20)
      .regex(/^\+?[0-9\s.-]+$/, "Phone must contain only digits and separators")
      .optional()
      .describe(
        "Personal contact line; owner-only, never published in the directory",
      ),
    bio: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .optional()
      .describe("Free-text presentation of the practitioner"),
    availabilityStatus: z
      .enum(AvailabilityStatus)
      .optional()
      .describe("Calendar status: available, soon, or paused"),
    availableFrom: z.iso
      .date()
      .transform((value) => new Date(`${value}T00:00:00.000Z`))
      .optional()
      .describe(
        "When the calendar opens again, as an ISO date (YYYY-MM-DD); meaningful for the SOON status",
      ),
    radiusKm: z
      .number()
      .int()
      .min(5)
      .max(150)
      .optional()
      .describe("Travel radius the replacement accepts, in kilometres"),
    minRetrocession: z
      .number()
      .int()
      .min(0)
      .max(100)
      .optional()
      .describe("Minimum fee retrocession accepted, in percent"),
    clinicalActs: z
      .array(z.enum(ClinicalAct))
      .max(12)
      .optional()
      .describe("Clinical acts the practitioner is comfortable performing"),
    software: z
      .array(z.string().trim().min(1).max(60))
      .max(10)
      .optional()
      .describe("Practice software the practitioner uses"),
    imagingEquipment: z
      .array(z.string().trim().min(1).max(60))
      .max(10)
      .optional()
      .describe("Imaging equipment the practitioner can operate"),
  })
  .strict();

export const CreateProfileSchema = CreateProfileObjectSchema.refine(
  latLongsPaired,
  {
    message: "latitude and longitude must be provided together",
    path: ["latitude"],
  },
).refine(geoCodesAgree, {
  message: "departmentCode must match cityCodeInsee",
  path: ["departmentCode"],
});

export class CreateProfileDto extends createZodDto(CreateProfileSchema) {}

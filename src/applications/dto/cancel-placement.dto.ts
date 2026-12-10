import { z } from "zod";
import { textField } from "../../common/validation/text";
import { createZodDto } from "../../common/zod-dto";

export const CancelPlacementSchema = z
  .object({
    reason: textField(500, "Cancellation reason")
      .optional()
      .describe("Optional reason for cancelling the placement"),
  })
  .strict();

export class CancelPlacementDto extends createZodDto(CancelPlacementSchema) {}

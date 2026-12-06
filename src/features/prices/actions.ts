"use server";

import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { actionSuccess, AppError, toActionError, type ActionResult } from "@/lib/errors";
import { toValidationError } from "@/lib/form-data";
import { MAX_UPLOAD_BYTES } from "@/lib/excel/read-spreadsheet";
import { priceListInputSchema } from "@/schemas/order-bill";
import { getCurrentUser } from "@/lib/auth/session";
import { RateLimiter, thaiRetryMessage } from "@/lib/rate-limit";
import { createPriceList, previewPriceImport, type PriceImportPreview } from "@/services/price-list-service";

const mappingSchema = z.object({
  name: z.coerce.number().int().min(0).max(59),
  unit: z.coerce.number().int().min(0).max(59),
  price: z.coerce.number().int().min(0).max(59),
  code: z.preprocess((value) => (value === "" || value === null ? undefined : value), z.coerce.number().int().min(0).max(59).optional()),
  startRow: z.coerce.number().int().min(1).max(10_000),
});

// Parsing a 5 MB workbook is the most expensive request in the app: 20 per person per 10 minutes.
const uploads = new RateLimiter({ limit: 20, windowMs: 10 * 60_000 });

/** Reads the file and returns the review table. Writes nothing. */
export async function previewPriceImportAction(
  formData: FormData,
): Promise<ActionResult<PriceImportPreview & { fileName: string }>> {
  try {
    const user = await getCurrentUser();
    if (user) {
      const check = uploads.hit(user.id);
      if (!check.ok) throw new AppError("RATE_LIMITED", thaiRetryMessage(check.retryAfterSeconds));
    }

    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) throw new AppError("VALIDATION", "กรุณาเลือกไฟล์");
    if (file.size > MAX_UPLOAD_BYTES) throw new AppError("VALIDATION", "ไฟล์ใหญ่เกิน 5 MB");

    const mapping =
      formData.get("name") !== null
        ? mappingSchema.parse({
            name: formData.get("name"),
            unit: formData.get("unit"),
            price: formData.get("price"),
            code: formData.get("code"),
            startRow: formData.get("startRow"),
          })
        : undefined;

    const preview = await previewPriceImport(new Uint8Array(await file.arrayBuffer()), mapping);
    // Only the base name, cut to a sane length: it is shown back and stored for traceability.
    const fileName = file.name.split(/[\\/]/).pop()!.slice(0, 200);
    return actionSuccess({ ...preview, fileName });
  } catch (error) {
    if (error instanceof ZodError) return toActionError(toValidationError(error));
    return toActionError(error);
  }
}

export async function createPriceListAction(raw: unknown): Promise<ActionResult<{ priceListId: string; lineCount: number }>> {
  try {
    const result = await createPriceList(priceListInputSchema.parse(raw));
    revalidatePath("/prices");
    return actionSuccess(result);
  } catch (error) {
    if (error instanceof ZodError) return toActionError(toValidationError(error));
    return toActionError(error);
  }
}

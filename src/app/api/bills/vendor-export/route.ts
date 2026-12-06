import { NextResponse } from "next/server";
import { z } from "zod";
import { isValidIsoDate } from "@/lib/date";
import { exportVendorWorkbook } from "@/services/order-bill-service";
import { excelError, excelResponse } from "../excel-response";

const querySchema = z
  .object({
    supplier: z.string().uuid(),
    from: z.string().refine(isValidIsoDate),
    to: z.string().refine(isValidIsoDate),
    location: z.string().uuid().optional(),
  })
  // Same 14-day ceiling as the screen: a supplier sheet is a week or two, not a year.
  .refine(
    (query) =>
      query.from <= query.to &&
      Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`) <= 13 * 86_400_000,
  );

/** Excel copy of a supplier order sheet. Permission and audit happen inside the service. */
export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = querySchema.safeParse(params);
  if (!parsed.success) return NextResponse.json({ error: "ช่วงวันที่หรือผู้ขายไม่ถูกต้อง" }, { status: 400 });

  try {
    return excelResponse(
      await exportVendorWorkbook({
        supplierId: parsed.data.supplier,
        from: parsed.data.from,
        to: parsed.data.to,
        locationId: parsed.data.location,
      }),
    );
  } catch (error) {
    return excelError(error);
  }
}

import { NextResponse } from "next/server";
import { exportOrderBillWorkbook } from "@/services/order-bill-service";
import { excelError, excelResponse } from "../../excel-response";

/** Excel copy of one bill. Permission and audit happen inside the service. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "ไม่พบบิล" }, { status: 404 });
  try {
    return excelResponse(await exportOrderBillWorkbook(id));
  } catch (error) {
    return excelError(error);
  }
}

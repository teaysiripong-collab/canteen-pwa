import { NextResponse } from "next/server";
import { AppError, httpStatusFor } from "@/lib/errors";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function excelResponse(file: { buffer: Buffer; filename: string }) {
  return new NextResponse(new Uint8Array(file.buffer), {
    headers: {
      "content-type": XLSX,
      // The filename is built from codes and ISO dates only, so it cannot break the header.
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export function excelError(error: unknown) {
  if (error instanceof AppError) {
    return NextResponse.json({ error: error.message }, { status: httpStatusFor(error) });
  }
  console.error("[excel export]", error);
  return NextResponse.json({ error: "ส่งออกไฟล์ไม่สำเร็จ" }, { status: 500 });
}

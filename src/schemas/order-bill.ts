import { z } from "zod";
import { isValidIsoDate } from "@/lib/date";
import { optionalNonNegativeQtySchema, optionalTextSchema, uuidSchema } from "./common";

export const orderBillStatuses = ["DRAFT", "CONFIRMED", "CANCELLED"] as const;
export type OrderBillStatus = (typeof orderBillStatuses)[number];

export const ORDER_BILL_STATUS_LABELS_TH: Record<OrderBillStatus, string> = {
  DRAFT: "ร่าง",
  CONFIRMED: "ยืนยันแล้ว",
  CANCELLED: "ยกเลิก",
};

export const ORDER_BILL_STATUS_TONES: Record<OrderBillStatus, "muted" | "warning" | "success"> = {
  DRAFT: "warning",
  CONFIRMED: "success",
  CANCELLED: "muted",
};

const isoDateSchema = z.string().trim().refine(isValidIsoDate, "วันที่ไม่ถูกต้อง");

/** Bills are typed by hand; a ceiling keeps a malformed request from being validated at length. */
export const MAX_BILL_LINES = 400;

export const orderBillLineSchema = z.object({
  /** Null for the "อื่น ๆ" group. */
  menuId: uuidSchema.nullable(),
  itemId: uuidSchema,
  unitId: uuidSchema,
  supplierId: uuidSchema.nullable(),
  /** The kitchen's shorthand, "30+20" = day 30 / night 20. Parsed by the service. */
  quantities: z.string().trim().min(1, "กรุณากรอกจำนวน").max(60, "จำนวนยาวเกินไป"),
  /** Blank = take the price from the price list in force on the bill date. */
  unitPrice: optionalNonNegativeQtySchema,
  deliveryNote: z
    .string()
    .trim()
    .max(60, "หมายเหตุการส่งยาวเกินไป")
    .optional()
    .transform((value) => (value === "" ? undefined : value)),
  deliverPreviousDay: z.boolean().default(false),
});

export const orderBillHeaderSchema = z.object({
  locationId: uuidSchema,
  billDate: isoDateSchema,
  slotId: uuidSchema,
  note: optionalTextSchema,
});

export const orderBillInputSchema = orderBillHeaderSchema
  .extend({
    lines: z.array(orderBillLineSchema).max(MAX_BILL_LINES, `บิลหนึ่งใบมีได้ไม่เกิน ${MAX_BILL_LINES} รายการ`),
  })
  .refine(
    (input) =>
      new Set(input.lines.map((line) => `${line.menuId ?? "-"}:${line.itemId}`)).size ===
      input.lines.length,
    { message: "มีวัตถุดิบซ้ำในเมนูเดียวกัน", path: ["lines"] },
  );

export type OrderBillInput = z.infer<typeof orderBillInputSchema>;
export type OrderBillLineInput = z.infer<typeof orderBillLineSchema>;

export const versionSchema = z.coerce.number().int().positive();

export const reasonSchema = z
  .string()
  .trim()
  .min(3, "กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร")
  .max(300, "เหตุผลยาวเกินไป");

export const copyOrderBillSchema = z.object({
  fromBillId: uuidSchema,
  billDate: isoDateSchema,
  slotId: uuidSchema.optional(),
  locationId: uuidSchema.optional(),
});

export type CopyOrderBillInput = z.infer<typeof copyOrderBillSchema>;

export const priceListLineSchema = z.object({
  itemId: uuidSchema,
  unitId: uuidSchema,
  unitPrice: z.coerce
    .number({ invalid_type_error: "ราคาต้องเป็นตัวเลข" })
    .min(0, "ราคาต้องไม่ติดลบ")
    .max(9_999_999, "ราคามากเกินไป"),
  sourceName: z.string().trim().max(200).optional(),
  sourceRow: z.number().int().positive().optional(),
});

export const MAX_PRICE_LIST_LINES = 5000;

export const priceListInputSchema = z
  .object({
    nameTh: z.string().trim().min(1, "กรุณาตั้งชื่อรายการราคา").max(120, "ชื่อยาวเกินไป"),
    effectiveFrom: isoDateSchema,
    sourceFileName: z.string().trim().max(200).optional(),
    note: optionalTextSchema,
    lines: z
      .array(priceListLineSchema)
      .min(1, "ต้องมีราคาอย่างน้อย 1 รายการ")
      .max(MAX_PRICE_LIST_LINES, `นำเข้าได้ไม่เกิน ${MAX_PRICE_LIST_LINES} รายการต่อครั้ง`),
  })
  .refine(
    (input) =>
      new Set(input.lines.map((line) => `${line.itemId}:${line.unitId}`)).size === input.lines.length,
    { message: "มีวัตถุดิบและหน่วยซ้ำกันในรายการราคา", path: ["lines"] },
  );

export type PriceListInput = z.infer<typeof priceListInputSchema>;

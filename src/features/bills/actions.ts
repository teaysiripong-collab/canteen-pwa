"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionSuccess, toActionError, type ActionResult } from "@/lib/errors";
import { toValidationError } from "@/lib/form-data";
import {
  copyOrderBillSchema,
  orderBillInputSchema,
  reasonSchema,
  versionSchema,
} from "@/schemas/order-bill";
import {
  cancelOrderBill,
  confirmOrderBill,
  copyOrderBill,
  createOrderBill,
  reopenOrderBill,
  updateOrderBill,
} from "@/services/order-bill-service";

type BillResult = ActionResult<{ billId: string; version: number }>;

function fail(error: unknown) {
  if (error instanceof ZodError) return toActionError(toValidationError(error));
  return toActionError(error);
}

function refresh(billId?: string) {
  revalidatePath("/bills");
  if (billId) revalidatePath(`/bills/${billId}`);
}

export async function saveOrderBillAction(
  raw: unknown,
  billId?: string,
  expectedVersion?: number,
): Promise<BillResult> {
  try {
    const input = orderBillInputSchema.parse(raw);
    const result = billId
      ? await updateOrderBill(billId, input, versionSchema.parse(expectedVersion))
      : await createOrderBill(input);
    refresh(result.billId);
    return actionSuccess(result);
  } catch (error) {
    return fail(error);
  }
}

export async function confirmOrderBillAction(billId: string, expectedVersion: number): Promise<BillResult> {
  try {
    const result = await confirmOrderBill(billId, versionSchema.parse(expectedVersion));
    refresh(billId);
    return actionSuccess(result);
  } catch (error) {
    return fail(error);
  }
}

export async function reopenOrderBillAction(billId: string, reason: string): Promise<BillResult> {
  try {
    const result = await reopenOrderBill(billId, reasonSchema.parse(reason));
    refresh(billId);
    return actionSuccess(result);
  } catch (error) {
    return fail(error);
  }
}

export async function cancelOrderBillAction(
  billId: string,
  reason: string,
): Promise<ActionResult<{ billId: string }>> {
  try {
    const result = await cancelOrderBill(billId, reasonSchema.parse(reason));
    refresh(billId);
    return actionSuccess(result);
  } catch (error) {
    return fail(error);
  }
}

export async function copyOrderBillAction(raw: unknown): Promise<BillResult> {
  try {
    const result = await copyOrderBill(copyOrderBillSchema.parse(raw));
    refresh(result.billId);
    return actionSuccess(result);
  } catch (error) {
    return fail(error);
  }
}

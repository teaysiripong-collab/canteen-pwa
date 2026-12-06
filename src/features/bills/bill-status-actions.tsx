"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog, Dialog, DialogContent } from "@/components/ui/dialog";
import { DatePicker, Field, Input, Select } from "@/components/ui/field";
import { FormAlert } from "@/components/ui/states";
import {
  cancelOrderBillAction,
  confirmOrderBillAction,
  copyOrderBillAction,
  reopenOrderBillAction,
} from "./actions";

/**
 * Workflow buttons for one bill. Confirming is a separate, deliberate step from saving, and
 * reopening or cancelling asks for a reason that goes into the audit log.
 */
export function BillStatusActions({
  billId,
  version,
  status,
  canManage,
  canConfirm,
  blocking,
  slots,
  defaultSlotId,
}: {
  billId: string;
  version: number;
  status: "DRAFT" | "CONFIRMED" | "CANCELLED";
  canManage: boolean;
  canConfirm: boolean;
  /** Number of errors the checks found; confirming is disabled while there are any. */
  blocking: number;
  slots: { id: string; nameTh: string }[];
  defaultSlotId: string;
}) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();
  const [dialog, setDialog] = React.useState<null | "confirm" | "reopen" | "cancel" | "copy">(null);
  const [reason, setReason] = React.useState("");
  const [copyDate, setCopyDate] = React.useState("");
  const [copySlot, setCopySlot] = React.useState(defaultSlotId);

  const close = () => {
    setDialog(null);
    setReason("");
  };

  const run = (action: () => Promise<{ ok: true; data: { billId: string } } | { ok: false; message: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.message);
        close();
        return;
      }
      close();
      if (result.data.billId !== billId) router.push(`/bills/${result.data.billId}`);
      else router.refresh();
    });
  };

  const reasonValid = reason.trim().length >= 3;

  return (
    <div className="flex flex-col gap-2">
      {error ? <FormAlert message={error} /> : null}
      <div className="flex flex-wrap gap-2">
        {status === "DRAFT" && canConfirm ? (
          <Button
            onClick={() => setDialog("confirm")}
            disabled={blocking > 0 || pending}
            title={blocking > 0 ? "แก้รายการที่ต้องแก้ด้านบนก่อน" : undefined}
          >
            ยืนยันบิล
          </Button>
        ) : null}
        {status === "CONFIRMED" && canConfirm ? (
          <Button variant="secondary" onClick={() => setDialog("reopen")} disabled={pending}>
            เปิดแก้บิล
          </Button>
        ) : null}
        {canManage && status !== "CANCELLED" ? (
          <Button variant="secondary" onClick={() => setDialog("copy")} disabled={pending}>
            คัดลอกไปวันอื่น
          </Button>
        ) : null}
        {canManage && (status === "DRAFT" || (status === "CONFIRMED" && canConfirm)) ? (
          <Button variant="ghost" onClick={() => setDialog("cancel")} disabled={pending}>
            ยกเลิกบิล
          </Button>
        ) : null}
      </div>

      <ConfirmationDialog
        open={dialog === "confirm"}
        onOpenChange={(open) => (open ? setDialog("confirm") : close())}
        title="ยืนยันบิลนี้?"
        description="หลังยืนยัน ราคาในบิลจะถูกล็อก และบิลจะเข้าใบสั่งของผู้ขาย ถ้าต้องแก้ภายหลังต้องเปิดแก้พร้อมระบุเหตุผล"
        confirmLabel="ยืนยันบิล"
        loading={pending}
        onConfirm={() => run(() => confirmOrderBillAction(billId, version))}
      />

      <Dialog open={dialog === "reopen" || dialog === "cancel"} onOpenChange={(open) => (open ? null : close())}>
        <DialogContent
          title={dialog === "reopen" ? "เปิดแก้บิลที่ยืนยันแล้ว" : "ยกเลิกบิล"}
          description="เหตุผลจะถูกบันทึกไว้ใน Audit Log"
        >
          <Field label="เหตุผล" htmlFor="bill-reason" required>
            <Input
              id="bill-reason"
              value={reason}
              maxLength={300}
              autoFocus
              onChange={(event) => setReason(event.target.value)}
              placeholder={dialog === "reopen" ? "เช่น หัวหน้าแก้จำนวนไก่" : "เช่น ทำบิลผิดวัน"}
            />
          </Field>
          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={close} disabled={pending}>
              ไม่ทำ
            </Button>
            <Button
              variant={dialog === "cancel" ? "danger" : "primary"}
              disabled={!reasonValid}
              loading={pending}
              onClick={() =>
                run(() =>
                  dialog === "reopen" ? reopenOrderBillAction(billId, reason) : cancelOrderBillAction(billId, reason),
                )
              }
            >
              {dialog === "reopen" ? "เปิดแก้บิล" : "ยกเลิกบิล"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "copy"} onOpenChange={(open) => (open ? null : close())}>
        <DialogContent
          title="คัดลอกบิลไปวันอื่น"
          description="สร้างบิลร่างใหม่จากบิลนี้ ราคาจะดึงจากรายการราคาของวันใหม่"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="วันที่" htmlFor="copy-date" required>
              <DatePicker id="copy-date" value={copyDate} onChange={(event) => setCopyDate(event.target.value)} />
            </Field>
            <Field label="ช่วงเวลา" htmlFor="copy-slot" required>
              <Select id="copy-slot" value={copySlot} onChange={(event) => setCopySlot(event.target.value)}>
                {slots.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {slot.nameTh}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={close} disabled={pending}>
              ไม่ทำ
            </Button>
            <Button
              disabled={copyDate === ""}
              loading={pending}
              onClick={() => run(() => copyOrderBillAction({ fromBillId: billId, billDate: copyDate, slotId: copySlot }))}
            >
              สร้างบิลร่าง
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

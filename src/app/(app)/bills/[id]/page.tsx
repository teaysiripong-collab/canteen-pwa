import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { BillEditor } from "@/features/bills/bill-editor";
import { BillFindings } from "@/features/bills/bill-findings";
import { BillStatusActions } from "@/features/bills/bill-status-actions";
import { BillView } from "@/features/bills/bill-view";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { formatThaiDate } from "@/lib/date";
import { AppError } from "@/lib/errors";
import { PERMISSIONS, hasPermission } from "@/lib/permissions";
import { formatMoney } from "@/lib/quantity";
import { getBillEditorOptions } from "@/repositories/order-bill-repository";
import { ORDER_BILL_STATUS_LABELS_TH, ORDER_BILL_STATUS_TONES } from "@/schemas/order-bill";
import { getOrderBillDetail } from "@/services/order-bill-service";

export const dynamic = "force-dynamic";

export default async function BillPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePagePermission(PERMISSIONS.BILL_VIEW);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  let detail;
  try {
    detail = await getOrderBillDetail(user, id);
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    throw error;
  }

  const { bill, lines, findings, total } = detail;
  const canManage = hasPermission(user.permissions, PERMISSIONS.BILL_MANAGE);
  const canConfirm = hasPermission(user.permissions, PERMISSIONS.BILL_CONFIRM);
  const editable = bill.status === "DRAFT" && canManage;
  const options = await getBillEditorOptions(user.organizationId, bill.billDate);
  const blocking = findings.filter((finding) => finding.severity === "ERROR").length;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`บิล ${bill.slotName} · ${formatThaiDate(bill.billDate)}`}
        description={`${bill.locationName} · รวม ${formatMoney(total)} · ${lines.length} รายการ${
          bill.createdByName ? ` · ทำโดย ${bill.createdByName}` : ""
        }${bill.confirmedByName ? ` · ยืนยันโดย ${bill.confirmedByName}` : ""}`}
        actions={
          <>
            <StatusBadge tone={ORDER_BILL_STATUS_TONES[bill.status]}>
              {ORDER_BILL_STATUS_LABELS_TH[bill.status]}
            </StatusBadge>
            <Button asChild variant="secondary" size="sm">
              <a href={`/api/bills/${bill.id}/export`}>
                <Download className="h-4 w-4" aria-hidden />
                Excel
              </a>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href={`/bills/summary?date=${bill.billDate}&location=${bill.locationId}`}>สรุปทั้งวัน</Link>
            </Button>
          </>
        }
      />

      {bill.status === "CANCELLED" ? (
        <Card>
          <CardContent className="text-sm text-ink-muted">
            ยกเลิกแล้ว{bill.cancelReason ? ` — เหตุผล: ${bill.cancelReason}` : ""}
          </CardContent>
        </Card>
      ) : (
        <BillFindings findings={findings} />
      )}

      <BillStatusActions
        billId={bill.id}
        version={bill.version}
        status={bill.status}
        canManage={canManage}
        canConfirm={canConfirm}
        blocking={blocking}
        slots={options.slots}
        defaultSlotId={bill.slotId}
      />

      {editable ? (
        <BillEditor
          key={`${bill.id}:${bill.version}`}
          billId={bill.id}
          version={bill.version}
          savedLabel={`บันทึกล่าสุด ${new Intl.DateTimeFormat("th-TH", {
            timeZone: "Asia/Bangkok",
            hour: "2-digit",
            minute: "2-digit",
          }).format(bill.updatedAt)}`}
          options={options}
          menuNames={Object.fromEntries(
            lines.filter((line) => line.menuId).map((line) => [line.menuId!, line.menuName ?? ""]),
          )}
          initial={{
            locationId: bill.locationId,
            billDate: bill.billDate,
            slotId: bill.slotId,
            note: bill.note ?? "",
            lines: lines.map((line) => ({
              key: line.id,
              menuId: line.menuId,
              itemId: line.itemId,
              unitId: line.unitId,
              supplierId: line.supplierId,
              quantities: line.quantitiesText,
              unitPrice: line.priceOverridden && line.unitPrice !== null ? String(Number(line.unitPrice)) : "",
              deliveryNote: line.deliveryNote ?? "",
              deliverPreviousDay: line.deliverPreviousDay,
            })),
          }}
        />
      ) : (
        <BillView lines={lines} periods={detail.periods} total={total} />
      )}
    </div>
  );
}

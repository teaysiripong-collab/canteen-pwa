import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DatePicker, Field, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/states";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { formatThaiDate, isValidIsoDate, todayIso } from "@/lib/date";
import { PERMISSIONS } from "@/lib/permissions";
import { formatMoney } from "@/lib/quantity";
import { getMasterDataOptions } from "@/repositories/master-data-repository";
import { ORDER_BILL_STATUS_LABELS_TH, ORDER_BILL_STATUS_TONES, type OrderBillStatus } from "@/schemas/order-bill";
import { getBillDaySummary } from "@/services/order-bill-service";

export const dynamic = "force-dynamic";

export default async function BillDaySummaryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePagePermission(PERMISSIONS.BILL_VIEW);
  const params = await searchParams;
  const date = typeof params.date === "string" && isValidIsoDate(params.date) ? params.date : todayIso();
  const { locations } = await getMasterDataOptions(user.organizationId);
  const requested = typeof params.location === "string" ? params.location : "";
  const locationId =
    locations.find((location) => location.id === requested)?.id ??
    locations.find((location) => location.id === user.defaultLocationId)?.id ??
    locations[0]?.id;

  const summary = locationId ? await getBillDaySummary(user.organizationId, date, locationId) : null;
  const locationName = locations.find((location) => location.id === locationId)?.nameTh ?? "";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="สรุปบิลทั้งวัน" description={`${locationName} · ${formatThaiDate(date)}`} />

      <Card>
        <CardContent>
          <form method="get" className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label="วันที่" htmlFor="date">
              <DatePicker id="date" name="date" defaultValue={date} />
            </Field>
            <Field label="อาคาร" htmlFor="location">
              <Select id="location" name="location" defaultValue={locationId}>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.nameTh}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="secondary">
              แสดง
            </Button>
          </form>
        </CardContent>
      </Card>

      {!summary || summary.slots.length === 0 ? (
        <Card>
          <EmptyState title="ยังไม่มีบิลของวันนี้" description="บิลที่ยกเลิกแล้วไม่นับรวม" />
        </Card>
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-col gap-1">
              <p className="text-sm text-ink-muted">ยอดรวมทั้งวัน (ทุกช่วงเวลา ทุกผู้ขาย)</p>
              <p className="text-3xl font-semibold tabular-nums text-ink">{formatMoney(summary.total)}</p>
              {summary.budget !== null ? (
                <p className={summary.overBudget ? "text-sm font-medium text-critical" : "text-sm text-ink-muted"}>
                  {summary.overBudget ? "เกินงบต่อวัน" : "ไม่เกินงบต่อวัน"} {formatMoney(summary.budget)}
                </p>
              ) : null}
            </CardContent>
          </Card>

          {summary.overBudget ? (
            <Card>
              <CardHeader>
                <CardTitle>เมนูต้นทุนสูงสุด 3 อันดับ</CardTitle>
              </CardHeader>
              <CardContent>
                <ol className="flex flex-col gap-1.5 text-sm">
                  {summary.topMenus.map((menu, index) => (
                    <li key={`${menu.name}-${menu.slotName}`} className="flex justify-between gap-3">
                      <span>
                        {index + 1}. {menu.name} <span className="text-ink-muted">({menu.slotName})</span>
                      </span>
                      <span className="tabular-nums">{formatMoney(menu.total)}</span>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>แยกตามช่วงเวลา</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col divide-y divide-border text-sm">
                  {summary.slots.map((slot) => (
                    <li key={slot.billId} className="flex items-center justify-between gap-3 py-2">
                      <Link href={`/bills/${slot.billId}`} className="text-brand underline-offset-4 hover:underline">
                        {slot.slotName}
                      </Link>
                      <span className="flex items-center gap-2">
                        <StatusBadge tone={ORDER_BILL_STATUS_TONES[slot.status as OrderBillStatus]}>
                          {ORDER_BILL_STATUS_LABELS_TH[slot.status as OrderBillStatus]}
                        </StatusBadge>
                        <span className="tabular-nums">{formatMoney(slot.total)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>แยกตามผู้ขาย</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col divide-y divide-border text-sm">
                  {summary.suppliers.map((supplier) => (
                    <li key={supplier.name} className="flex justify-between gap-3 py-2">
                      <span>{supplier.name}</span>
                      <span className="tabular-nums">{formatMoney(supplier.total)}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

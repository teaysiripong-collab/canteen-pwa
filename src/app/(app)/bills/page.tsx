import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ItemCard } from "@/components/ui/cards";
import { DatePicker, Field, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/states";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { addDays, formatThaiDate, isValidIsoDate, todayIso } from "@/lib/date";
import { PERMISSIONS, hasPermission } from "@/lib/permissions";
import { formatMoney, sumQty } from "@/lib/quantity";
import { getMasterDataOptions } from "@/repositories/master-data-repository";
import {
  ORDER_BILL_STATUS_LABELS_TH,
  ORDER_BILL_STATUS_TONES,
  orderBillStatuses,
  type OrderBillStatus,
} from "@/schemas/order-bill";
import { listOrderBills } from "@/services/order-bill-service";

export const dynamic = "force-dynamic";

const ISO = { test: isValidIsoDate };

export default async function BillsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePagePermission(PERMISSIONS.BILL_VIEW);
  const params = await searchParams;
  const pick = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");

  const today = todayIso();
  const from = ISO.test(pick("from")) ? pick("from") : addDays(today, -7);
  const to = ISO.test(pick("to")) ? pick("to") : addDays(today, 7);
  const status = (orderBillStatuses as readonly string[]).includes(pick("status"))
    ? (pick("status") as OrderBillStatus)
    : "all";
  const locationId = pick("location");

  const [{ locations }, rows] = await Promise.all([
    getMasterDataOptions(user.organizationId),
    listOrderBills(user.organizationId, {
      from,
      to,
      status,
      locationId: isUuid(locationId) ? locationId : undefined,
    }),
  ]);
  const canManage = hasPermission(user.permissions, PERMISSIONS.BILL_MANAGE);

  const byDate = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byDate.get(row.billDate) ?? [];
    list.push(row);
    byDate.set(row.billDate, list);
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="บิลสั่งวัตถุดิบ"
        description="หนึ่งบิลต่ออาคาร วันที่ และช่วงเวลา จำนวนแยกเช้า+ดึก"
        actions={
          <>
            <Button asChild variant="secondary">
              <Link href="/bills/vendor">ใบสั่งของผู้ขาย</Link>
            </Button>
            {canManage ? (
              <Button asChild>
                <Link href="/bills/new">
                  <Plus className="h-4 w-4" aria-hidden />
                  ทำบิลใหม่
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      <Card>
        <CardContent>
          <form method="get" className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto] sm:items-end">
            <Field label="ตั้งแต่" htmlFor="from">
              <DatePicker id="from" name="from" defaultValue={from} />
            </Field>
            <Field label="ถึง" htmlFor="to">
              <DatePicker id="to" name="to" defaultValue={to} />
            </Field>
            <Field label="อาคาร" htmlFor="location">
              <Select id="location" name="location" defaultValue={locationId}>
                <option value="">ทุกอาคาร</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.nameTh}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="สถานะ" htmlFor="status">
              <Select id="status" name="status" defaultValue={status}>
                <option value="all">ทั้งหมด</option>
                {orderBillStatuses.map((value) => (
                  <option key={value} value={value}>
                    {ORDER_BILL_STATUS_LABELS_TH[value]}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="secondary" className="col-span-2 sm:col-span-1">
              แสดง
            </Button>
          </form>
        </CardContent>
      </Card>

      {rows.length === 0 ? (
        <Card>
          <EmptyState
            title="ไม่มีบิลในช่วงวันที่นี้"
            description="ทำบิลใหม่ หรือเปิดบิลเก่าที่ตรวจแล้วแล้วกด “คัดลอกไปวันอื่น” เพื่อเริ่มจากยอดเดิม"
            action={
              canManage ? (
                <Button asChild>
                  <Link href="/bills/new">ทำบิลใหม่</Link>
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        [...byDate.entries()].map(([date, bills]) => {
          const dayTotal = sumQty(bills.filter((bill) => bill.status !== "CANCELLED").map((bill) => bill.total));
          const locationsOnDay = [...new Set(bills.map((bill) => bill.locationId))];
          return (
            <section key={date} className="flex flex-col gap-2" aria-label={formatThaiDate(date)}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-semibold text-ink">{formatThaiDate(date)}</h2>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                  <span className="whitespace-nowrap tabular-nums text-ink-muted">รวม {formatMoney(dayTotal)}</span>
                  {locationsOnDay.map((id) => (
                    <Link
                      key={id}
                      href={`/bills/summary?date=${date}&location=${id}`}
                      className="whitespace-nowrap text-brand underline-offset-4 hover:underline"
                    >
                      สรุปวัน {bills.find((bill) => bill.locationId === id)?.locationName}
                    </Link>
                  ))}
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {bills.map((bill) => (
                  <ItemCard
                    key={bill.id}
                    href={`/bills/${bill.id}`}
                    title={bill.slotName}
                    subtitle={bill.locationName}
                    badge={
                      <StatusBadge tone={ORDER_BILL_STATUS_TONES[bill.status as OrderBillStatus]}>
                        {ORDER_BILL_STATUS_LABELS_TH[bill.status as OrderBillStatus]}
                      </StatusBadge>
                    }
                    meta={
                      <span className="tabular-nums">
                        {bill.lineCount} รายการ · {formatMoney(bill.total)}
                        {bill.unpricedCount > 0 ? (
                          <span className="font-medium text-critical"> · ไม่มีราคา {bill.unpricedCount}</span>
                        ) : null}
                      </span>
                    }
                  />
                ))}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(value);
}

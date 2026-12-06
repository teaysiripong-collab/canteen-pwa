import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DatePicker, Field, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { FormAlert, EmptyState } from "@/components/ui/states";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { addDays, formatThaiDate, isValidIsoDate, todayIso } from "@/lib/date";
import { PERMISSIONS } from "@/lib/permissions";
import { formatQty } from "@/lib/quantity";
import { getMasterDataOptions } from "@/repositories/master-data-repository";
import { getVendorOrderSheet } from "@/services/order-bill-service";

export const dynamic = "force-dynamic";

const ISO = { test: isValidIsoDate };
const MAX_DAYS = 14;

export default async function VendorSheetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePagePermission(PERMISSIONS.BILL_VIEW);
  const params = await searchParams;
  const pick = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");

  const from = ISO.test(pick("from")) ? pick("from") : addDays(todayIso(), 1);
  let to = ISO.test(pick("to")) ? pick("to") : addDays(from, 5);
  if (to < from) to = from;
  if (to > addDays(from, MAX_DAYS - 1)) to = addDays(from, MAX_DAYS - 1);

  const { suppliers, locations } = await getMasterDataOptions(user.organizationId);
  const supplierId = suppliers.find((supplier) => supplier.id === pick("supplier"))?.id ?? "";
  const locationId = locations.find((location) => location.id === pick("location"))?.id;

  const sheet = supplierId
    ? await getVendorOrderSheet(user.organizationId, { supplierId, from, to, locationId })
    : null;
  const query = new URLSearchParams({ supplier: supplierId, from, to, ...(locationId ? { location: locationId } : {}) });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="ใบสั่งของผู้ขาย"
        description="รวมจากบิลที่ยืนยันแล้ว แยกตามวันส่งและกะ ของหมักย้ายไปวันก่อนหน้าแล้ว และปัดขึ้นตามขนาดแพ็กของผู้ขาย"
        actions={
          sheet && sheet.rows.length > 0 ? (
            <Button asChild variant="secondary">
              <a href={`/api/bills/vendor-export?${query.toString()}`}>
                <Download className="h-4 w-4" aria-hidden />
                Excel
              </a>
            </Button>
          ) : null
        }
      />

      <Card>
        <CardContent>
          <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr_auto] lg:items-end">
            <Field label="ผู้ขาย" htmlFor="supplier" required>
              <Select id="supplier" name="supplier" defaultValue={supplierId}>
                <option value="">เลือกผู้ขาย</option>
                {suppliers.map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.nameTh}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="ส่งตั้งแต่" htmlFor="from">
              <DatePicker id="from" name="from" defaultValue={from} />
            </Field>
            <Field label={`ถึง (ไม่เกิน ${MAX_DAYS} วัน)`} htmlFor="to">
              <DatePicker id="to" name="to" defaultValue={to} />
            </Field>
            <Field label="อาคาร" htmlFor="location">
              <Select id="location" name="location" defaultValue={locationId ?? ""}>
                <option value="">ทุกอาคาร</option>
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

      {!sheet ? (
        <Card>
          <EmptyState title="เลือกผู้ขายก่อน" description="ระบบจะรวมยอดจากทุกบิลที่ยืนยันแล้วในช่วงวันที่เลือก" />
        </Card>
      ) : (
        <>
          {sheet.draftsInRange > 0 ? (
            <FormAlert
              message={`มีบิลร่างที่ยังไม่ยืนยัน ${sheet.draftsInRange} ใบในช่วงนี้ — ยอดของบิลเหล่านั้นยังไม่อยู่ในใบสั่งนี้`}
            />
          ) : null}
          {sheet.rows.length === 0 ? (
            <Card>
              <EmptyState title="ไม่มีรายการของผู้ขายนี้" description="ในบิลที่ยืนยันแล้วของช่วงวันที่นี้" />
            </Card>
          ) : (
            <Card>
              <CardContent className="overflow-x-auto p-0">
                <table className="w-full text-sm">
                  <thead className="bg-surface-muted text-xs text-ink-muted">
                    <tr>
                      <th rowSpan={2} className="sticky left-0 bg-surface-muted px-4 py-2 text-left font-medium">
                        รายการ
                      </th>
                      <th rowSpan={2} className="px-2 py-2 text-left font-medium">
                        หน่วย
                      </th>
                      {sheet.dates.map((date) => (
                        <th
                          key={date}
                          colSpan={sheet.periods.length + 1}
                          className="border-l border-border px-2 py-1.5 text-center font-medium text-ink"
                        >
                          {formatThaiDate(date)}
                        </th>
                      ))}
                      <th rowSpan={2} className="border-l border-border px-4 py-2 text-right font-medium">
                        รวม
                      </th>
                    </tr>
                    <tr>
                      {sheet.dates.map((date) =>
                        [...sheet.periods.map((period) => period.nameTh), "สั่ง"].map((label, index) => (
                          <th
                            key={`${date}-${label}`}
                            className={`px-2 py-1 text-right font-medium ${index === 0 ? "border-l border-border" : ""}`}
                          >
                            {label}
                          </th>
                        )),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.rows.map((row) => (
                      <tr key={`${row.itemId}:${row.unitId}`} className="border-t border-border align-top">
                        <th scope="row" className="sticky left-0 bg-surface px-4 py-2 text-left font-normal text-ink">
                          {row.itemName}
                          {row.packSize ? (
                            <span className="block text-xs text-ink-muted">แพ็กละ {formatQty(row.packSize)}</span>
                          ) : null}
                        </th>
                        <td className="px-2 py-2">{row.unitName}</td>
                        {sheet.dates.map((date) => {
                          const cell = row.cells.get(date);
                          return [
                            ...sheet.periods.map((period, index) => (
                              <td
                                key={`${date}-${period.id}`}
                                className={`px-2 py-2 text-right tabular-nums ${index === 0 ? "border-l border-border" : ""}`}
                              >
                                {cell && Number(cell.periods[index]) !== 0 ? formatQty(cell.periods[index]!) : ""}
                              </td>
                            )),
                            <td key={`${date}-order`} className="px-2 py-2 text-right font-medium tabular-nums">
                              {cell ? formatQty(cell.orderTotal) : ""}
                              {cell && cell.movedFrom.length > 0 ? (
                                <span className="block text-xs font-normal text-info">
                                  รวมของหมักของ {cell.movedFrom.map((d) => formatThaiDate(d)).join(", ")}
                                </span>
                              ) : null}
                            </td>,
                          ];
                        })}
                        <td className="border-l border-border px-4 py-2 text-right font-semibold tabular-nums">
                          {formatQty(row.orderTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

import { Card, CardContent } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatMoney, formatQty, sumQty } from "@/lib/quantity";
import type { OrderBillLineView } from "@/services/order-bill-service";

/** Read-only bill, laid out like the paper bill: menu header, then its lines. */
export function BillView({
  lines,
  periods,
  total,
}: {
  lines: OrderBillLineView[];
  periods: { id: string; nameTh: string }[];
  total: string;
}) {
  const groups = new Map<string, OrderBillLineView[]>();
  for (const line of lines) {
    const key = line.menuId ?? "__other__";
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }

  return (
    <Card>
      <CardContent className="overflow-x-auto p-0">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="bg-surface-muted text-left text-xs text-ink-muted">
            <tr>
              <th className="px-4 py-2 font-medium">วัตถุดิบ</th>
              {periods.map((period) => (
                <th key={period.id} className="px-2 py-2 text-right font-medium">
                  {period.nameTh}
                </th>
              ))}
              <th className="px-2 py-2 text-right font-medium">รวม</th>
              <th className="px-2 py-2 font-medium">หน่วย</th>
              <th className="px-2 py-2 font-medium">ผู้ขาย</th>
              <th className="px-2 py-2 text-right font-medium">ราคา/หน่วย</th>
              <th className="px-4 py-2 text-right font-medium">เป็นเงิน</th>
            </tr>
          </thead>
          {[...groups.entries()].map(([key, groupLines]) => (
            <tbody key={key} className="border-t border-border">
              <tr className="bg-surface-sunken">
                <th colSpan={periods.length + 5} className="px-4 py-1.5 text-left font-semibold text-ink">
                  {groupLines[0]!.menuName ?? "อื่น ๆ"}
                </th>
                <td className="px-4 py-1.5 text-right font-semibold tabular-nums text-ink">
                  {formatMoney(sumQty(groupLines.map((line) => line.amount ?? "0")))}
                </td>
              </tr>
              {groupLines.map((line) => (
                <tr key={line.id} className="border-t border-border/60 align-top">
                  <td className="px-4 py-2 text-ink">
                    {line.itemName}
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      {line.deliverPreviousDay ? <StatusBadge tone="info">ส่งล่วงหน้า 1 วัน</StatusBadge> : null}
                      {line.deliveryNote ? <StatusBadge tone="muted">ส่ง {line.deliveryNote}</StatusBadge> : null}
                      {line.priceOverridden ? <StatusBadge tone="warning">ราคากรอกเอง</StatusBadge> : null}
                    </div>
                  </td>
                  {periods.map((period) => {
                    const entry = line.periodQuantities.find((row) => row.mealPeriodId === period.id);
                    return (
                      <td key={period.id} className="px-2 py-2 text-right tabular-nums">
                        {entry ? formatQty(entry.quantity) : "—"}
                      </td>
                    );
                  })}
                  <td className="px-2 py-2 text-right font-medium tabular-nums">{formatQty(line.totalQty)}</td>
                  <td className="px-2 py-2">{line.unitName}</td>
                  <td className="px-2 py-2 text-ink-muted">{line.supplierName ?? "—"}</td>
                  <td className="px-2 py-2 text-right tabular-nums">
                    {line.unitPrice === null ? <span className="text-critical">ไม่มีราคา</span> : formatQty(line.unitPrice, 2)}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {line.amount === null ? "—" : formatMoney(line.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
          <tfoot className="border-t-2 border-border-strong">
            <tr>
              <td colSpan={periods.length + 5} className="px-4 py-2 text-right font-semibold">
                รวมทั้งบิล
              </td>
              <td className="px-4 py-2 text-right font-semibold tabular-nums">{formatMoney(total)}</td>
            </tr>
          </tfoot>
        </table>
      </CardContent>
    </Card>
  );
}

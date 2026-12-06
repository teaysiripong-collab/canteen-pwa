import { notFound } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { formatThaiDate } from "@/lib/date";
import { PERMISSIONS } from "@/lib/permissions";
import { formatMoney } from "@/lib/quantity";
import { getPriceList } from "@/services/price-list-service";

export const dynamic = "force-dynamic";

export default async function PriceListPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePagePermission(PERMISSIONS.BILL_VIEW);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const list = await getPriceList(user.organizationId, id);
  if (!list) notFound();

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={list.nameTh}
        description={`ใช้ตั้งแต่ ${formatThaiDate(list.effectiveFrom)} · ${list.lines.length} ราคา${
          list.sourceFileName ? ` · จากไฟล์ ${list.sourceFileName}` : ""
        } · รายการราคาแก้ไขไม่ได้ ถ้าราคาผิดให้นำเข้ารายการใหม่`}
      />
      <Card>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="bg-surface-muted text-left text-xs text-ink-muted">
              <tr>
                <th className="px-4 py-2 font-medium">แถวในไฟล์</th>
                <th className="px-4 py-2 font-medium">วัตถุดิบ</th>
                <th className="px-4 py-2 font-medium">ชื่อในไฟล์</th>
                <th className="px-4 py-2 font-medium">หน่วย</th>
                <th className="px-4 py-2 text-right font-medium">ราคา/หน่วย</th>
              </tr>
            </thead>
            <tbody>
              {list.lines.map((line) => (
                <tr key={line.id} className="border-t border-border">
                  <td className="px-4 py-1.5 tabular-nums text-ink-muted">{line.sourceRow ?? "—"}</td>
                  <td className="px-4 py-1.5">
                    {line.itemName} <span className="text-ink-muted">{line.itemCode}</span>
                  </td>
                  <td className="px-4 py-1.5 text-ink-muted">{line.sourceName ?? "—"}</td>
                  <td className="px-4 py-1.5">{line.unitName}</td>
                  <td className="px-4 py-1.5 text-right tabular-nums">{formatMoney(line.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

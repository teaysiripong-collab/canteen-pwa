import Link from "next/link";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ItemCard } from "@/components/ui/cards";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/states";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { formatThaiDate, todayIso } from "@/lib/date";
import { PERMISSIONS, hasPermission } from "@/lib/permissions";
import { listPriceLists } from "@/services/price-list-service";

export const dynamic = "force-dynamic";

export default async function PriceListsPage() {
  const user = await requirePagePermission(PERMISSIONS.BILL_VIEW);
  const lists = await listPriceLists(user.organizationId);
  const canImport = hasPermission(user.permissions, PERMISSIONS.PRICE_LIST_MANAGE);
  const today = todayIso();
  const currentId = lists.find((list) => list.effectiveFrom <= today)?.id;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="รายการราคาวัตถุดิบ"
        description="บิลใช้ราคาจากรายการล่าสุดที่มีผลไม่เกินวันที่ของบิล วัตถุดิบที่ไม่อยู่ในไฟล์เดือนนี้จะใช้ราคาจากรายการก่อนหน้า"
        actions={
          canImport ? (
            <Button asChild>
              <Link href="/prices/import">
                <Upload className="h-4 w-4" aria-hidden />
                นำเข้าจาก Excel
              </Link>
            </Button>
          ) : null
        }
      />

      {lists.length === 0 ? (
        <Card>
          <EmptyState
            title="ยังไม่มีรายการราคา"
            description="นำเข้าไฟล์ราคาประจำเดือนจาก Excel เพื่อให้บิลคิดราคาเองได้"
          />
        </Card>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {lists.map((list) => (
            <ItemCard
              key={list.id}
              href={`/prices/${list.id}`}
              title={list.nameTh}
              subtitle={`ใช้ตั้งแต่ ${formatThaiDate(list.effectiveFrom)}`}
              badge={
                list.id === currentId ? (
                  <StatusBadge tone="success">ใช้อยู่</StatusBadge>
                ) : list.effectiveFrom > today ? (
                  <StatusBadge tone="info">ยังไม่ถึงวันใช้</StatusBadge>
                ) : null
              }
              meta={
                <span>
                  {list.lineCount} ราคา
                  {list.sourceFileName ? ` · ${list.sourceFileName}` : ""}
                  {list.createdByName ? ` · โดย ${list.createdByName}` : ""}
                </span>
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

import { PageHeader } from "@/components/ui/page-header";
import { PriceImporter } from "@/features/prices/price-importer";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { todayIso } from "@/lib/date";
import { PERMISSIONS } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export default async function PriceImportPage() {
  await requirePagePermission(PERMISSIONS.PRICE_LIST_MANAGE);
  const today = todayIso();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="นำเข้าราคาจาก Excel"
        description="ระบบอ่านไฟล์อย่างเดียว ไม่แก้ไขไฟล์ต้นฉบับ และยังไม่บันทึกอะไรจนกว่าจะกดบันทึก"
      />
      <PriceImporter defaultEffectiveFrom={`${today.slice(0, 7)}-01`} />
    </div>
  );
}

import { PageHeader } from "@/components/ui/page-header";
import { BillEditor } from "@/features/bills/bill-editor";
import { requirePagePermission } from "@/lib/auth/page-guard";
import { addDays, todayIso } from "@/lib/date";
import { PERMISSIONS } from "@/lib/permissions";
import { getBillEditorOptions } from "@/repositories/order-bill-repository";

export const dynamic = "force-dynamic";

export default async function NewBillPage() {
  const user = await requirePagePermission(PERMISSIONS.BILL_MANAGE);
  // Bills are written ahead of the day they are cooked; tomorrow is the usual target.
  const billDate = addDays(todayIso(), 1);
  const options = await getBillEditorOptions(user.organizationId, billDate);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="ทำบิลใหม่"
        description="เลือกอาคาร วันที่ และช่วงเวลา แล้วเพิ่มเมนูและวัตถุดิบ — ถ้ามีบิลรอบก่อนที่ตรวจแล้ว เปิดบิลนั้นแล้วกด “คัดลอกไปวันอื่น” จะเร็วกว่า"
      />
      <BillEditor
        initial={{
          locationId: user.defaultLocationId ?? options.locations[0]?.id ?? "",
          billDate,
          slotId: options.slots[0]?.id ?? "",
          note: "",
          lines: [],
        }}
        options={options}
        menuNames={{}}
      />
    </div>
  );
}

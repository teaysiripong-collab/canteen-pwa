# บิลสั่งวัตถุดิบ — สถาปัตยกรรม ข้อมูล และ API

## ชั้นของโค้ด

```
หน้า (src/app/(app)/bills, /prices)      Server Component อ่านข้อมูล + ตรวจสิทธิ์หน้า
  └ ฟอร์ม (src/features/bills, /prices)  Client Component → Server Action
      └ actions.ts                      Zod parse, แปลง error เป็นภาษาไทย
          └ services/order-bill-service.ts, price-list-service.ts
                requirePermission → transaction → writeAuditLog
              └ lib/bill/checks.ts        กฎตรวจบิล (pure function, unit test ได้)
              └ lib/bill/vendor-sheet.ts  วันส่ง ของหมัก ปัดแพ็ก (pure)
              └ lib/excel/*               อ่าน/เขียน Excel, กัน formula injection
```

กฎตรวจบิลเป็น **กฎตายตัว ไม่ใช้ AI** ผลเดิมทุกครั้ง ทดสอบได้ และไม่ส่งข้อมูลออกนอกระบบ

## ตาราง (migration `0010_order_bills.sql`)

| ตาราง | หมายเหตุ |
| --- | --- |
| `order_slots` | ช่วงเวลาบริการ (06.00-07.00 …) ต่อองค์กร แก้ได้ ไม่ hardcode |
| `price_lists` / `price_list_items` | append-only · unique (รายการ, วัตถุดิบ, หน่วย) · เก็บชื่อและแถวในไฟล์ต้นทางไว้ตรวจย้อน |
| `order_bills` | `status` DRAFT/CONFIRMED/CANCELLED · `version` สำหรับ optimistic lock · unique index บางส่วน `(location, bill_date, slot) WHERE status <> 'CANCELLED'` กันบิลซ้ำระดับฐานข้อมูล |
| `order_bill_lines` | `menu_id` NULL = กลุ่ม "อื่น ๆ" · unique NULLS NOT DISTINCT (bill, menu, item) · `unit_price` ถูกตรึงตอนบันทึก · `price_overridden` |
| `order_bill_line_quantities` | จำนวนต่อกะ (`meal_periods`) จาก `30+20` |

เงินและจำนวนเป็น `numeric(18,4)` คำนวณด้วยจำนวนเต็มสเกล (BigInt) ใน `lib/quantity.ts` ไม่ใช้ float

## ความถูกต้องของข้อมูล

- ทุกการเขียนอยู่ใน transaction เดียว บรรทัดใดผิด → rollback ทั้งบิล
- แก้บิลด้วย compare-and-set บน `version`: ถ้ามีคนแก้ก่อน → `CONFLICT` ไม่ทับ
- Audit log เก็บ before/after ของทุกบรรทัด (เมนู วัตถุดิบ จำนวน หน่วย ราคา) และ `audit_logs` เป็น append-only ที่ระดับฐานข้อมูล (migration `0011`)
- บิลที่ยืนยันแล้วแก้ไม่ได้ ต้อง *เปิดแก้* พร้อมเหตุผลก่อน

## สิทธิ์

| permission | STORE | MANAGER | ADMIN | VIEWER |
| --- | :-: | :-: | :-: | :-: |
| `bill.view` | ✓ | ✓ | ✓ | ✓ |
| `bill.manage` (ทำ/แก้/คัดลอก/ยกเลิกร่าง) | ✓ | ✓ | ✓ | |
| `bill.confirm` (ยืนยัน/เปิดแก้/ยกเลิกบิลยืนยันแล้ว) | | ✓ | ✓ | |
| `price_list.manage` (นำเข้าราคา) | | ✓ | ✓ | |

## HTTP API (GET, ต้องล็อกอิน)

| Endpoint | สิทธิ์ | ผลลัพธ์ |
| --- | --- | --- |
| `GET /api/bills/{billId}/export` | `bill.view` | `.xlsx` ของบิล · ชื่อไฟล์ `bill_{อาคาร}_{วันที่}_{รอบ}.xlsx` |
| `GET /api/bills/vendor-export?supplier={uuid}&from=YYYY-MM-DD&to=YYYY-MM-DD[&location={uuid}]` | `bill.view` | `.xlsx` ใบสั่งของผู้ขาย · ช่วงไม่เกิน 14 วัน |
| `GET /api/health` | — | `{"status":"ok","database":"up"}` หรือ 503 |

รหัสตอบกลับ: `400` พารามิเตอร์ผิด · `401` ยังไม่ล็อกอิน · `403` ไม่มีสิทธิ์ · `404` ไม่พบ · `429` เรียกถี่เกิน (120 ครั้ง/นาที/IP, มี `Retry-After`) · ไฟล์ตอบพร้อม `Cache-Control: no-store` และ `X-Content-Type-Options: nosniff` · ทุกการดาวน์โหลดเขียน audit `EXPORT`

การเขียนข้อมูลทั้งหมดผ่าน **Server Action** (ไม่มี REST endpoint สำหรับเขียน) — Next.js ตรวจ Origin ให้ จึงกัน CSRF ได้

| Server Action | ไฟล์ |
| --- | --- |
| `saveOrderBillAction`, `confirmOrderBillAction`, `reopenOrderBillAction`, `cancelOrderBillAction`, `copyOrderBillAction` | `src/features/bills/actions.ts` |
| `previewPriceImportAction` (ไม่เขียนอะไร), `createPriceListAction` | `src/features/prices/actions.ts` |

## การนำเข้า Excel

- ตรวจชนิดไฟล์จาก **เนื้อไฟล์** (magic bytes) ไม่ใช่นามสกุล: `.xlsx` (zip), XML Spreadsheet 2003, ปฏิเสธ `.xls` binary พร้อมวิธีแปลง
- จำกัด 5 MB, 10,000 แถว, 60 คอลัมน์ · XML ที่มี `DOCTYPE`/`ENTITY` ถูกปฏิเสธ (กัน XXE / billion laughs)
- สูตรในไฟล์ใช้ค่าที่ Excel คำนวณเก็บไว้ ไม่รันสูตร
- error ของ parser ไม่ถูกส่งถึงผู้ใช้ (แสดงข้อความกลาง ๆ ภาษาไทย)

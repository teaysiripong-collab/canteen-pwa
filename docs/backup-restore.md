# สำรองและกู้คืนข้อมูล

ข้อมูลทั้งหมดอยู่ใน PostgreSQL ที่เดียว (ไฟล์ Excel ที่อัปโหลดไม่ถูกเก็บ) สำรองฐานข้อมูลก็พอ

## สำรอง

```bash
DATABASE_URL=postgres://... scripts/backup.sh            # เก็บใน ./backups
DATABASE_URL=postgres://... scripts/backup.sh /mnt/nas/canteen
KEEP_BACKUPS=60 DATABASE_URL=... scripts/backup.sh       # เก็บ 60 ไฟล์ล่าสุด (ค่าเริ่ม 30)
```

สคริปต์จะ

1. `pg_dump` แบบ custom format (บีบอัด) ลงไฟล์ชั่วคราว
2. ตรวจว่า `pg_restore` อ่านไฟล์ได้ — ไฟล์ที่อ่านไม่ได้จะไม่ถูกนับเป็น backup
3. เปลี่ยนชื่อเป็น `canteen-YYYYMMDD-HHMMSS.dump` สิทธิ์ `600` และเขียน checksum `.sha256`
4. ลบไฟล์เก่าเกินจำนวนที่เก็บ

กรณี Docker (ไม่ต้องติดตั้ง pg_dump บนเครื่อง)

```bash
mkdir -p backups
docker compose exec -T db pg_dump -U canteen -Fc canteen > backups/canteen-$(date +%Y%m%d-%H%M%S).dump
```

ตั้งให้รันทุกคืนด้วย cron (ตัวอย่าง 02:15)

```
15 2 * * * cd /opt/canteen && DATABASE_URL=postgres://... scripts/backup.sh /mnt/nas/canteen >> /var/log/canteen-backup.log 2>&1
```

ไฟล์ backup มีข้อมูลจริงทั้งหมด — เก็บนอกเครื่องเซิร์ฟเวอร์ (NAS/คลาวด์ขององค์กร) จำกัดคนเข้าถึง และ **ทดลองกู้คืนอย่างน้อยเดือนละครั้ง**

## กู้คืน

> กู้คืน = **แทนที่ข้อมูลทั้งหมด** ในฐานข้อมูลเป้าหมาย ต้องได้รับอนุมัติจากเจ้าของระบบก่อน และแจ้งผู้ใช้ให้หยุดใช้งานระหว่างกู้คืน

```bash
docker compose stop app                                   # หยุดรับงานใหม่ (กรณี Docker)
DATABASE_URL=postgres://.../canteen scripts/restore.sh backups/canteen-20261206-021500.dump canteen
docker compose start app
curl http://127.0.0.1:3000/api/health
```

ตัวป้องกันในสคริปต์

- อาร์กิวเมนต์ที่ 2 ต้องพิมพ์ **ชื่อฐานข้อมูลเป้าหมาย** ให้ตรงกับที่ `DATABASE_URL` ชี้ ถ้าไม่ตรงจะหยุดทันที (กันกู้ผิดฐาน)
- ตรวจ checksum และตรวจว่าไฟล์อ่านได้ก่อนแตะข้อมูล
- **สำรองข้อมูลปัจจุบันก่อน** ลง `backups/pre-restore/` เผื่อต้องย้อนกลับ
- กู้คืนใน transaction เดียว (`--single-transaction --exit-on-error`) ถ้าขั้นใดล้ม ฐานข้อมูลอยู่ในสภาพเดิมทุกประการ

## ทดลองกู้คืนโดยไม่กระทบระบบจริง

```bash
createdb canteen_restore_check
DATABASE_URL=postgres://.../canteen_restore_check scripts/restore.sh backups/<ไฟล์>.dump canteen_restore_check
psql postgres://.../canteen_restore_check -c "select count(*) from order_bills"
dropdb canteen_restore_check
```

## ผลทดสอบจริง (6 ธ.ค. 2569)

- backup ฐาน dev → ไฟล์ 192 KB อ่านกลับได้
- restore ด้วยชื่อฐานผิด → ถูกปฏิเสธ (exit 1) ไม่มีอะไรเปลี่ยน
- restore ลงฐานเปล่า และลงฐานที่มีข้อมูลถูกแก้ไว้ → จำนวนแถว `order_bills` 2, `order_bill_lines` 8, `price_list_items` 25, `items` 18, `audit_logs` 20 ตรงกับต้นฉบับทุกตาราง

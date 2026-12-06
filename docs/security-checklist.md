# Security checklist

สถานะ ณ 6 ธ.ค. 2569 · ✅ ทำแล้วและมีเทส/ตรวจจริง · ⚠️ ทำแล้วบางส่วน/มีเงื่อนไข · ⬜ ยังไม่ได้ทำ

## การยืนยันตัวตนและสิทธิ์

| | รายการ | หลักฐาน |
| --- | --- | --- |
| ✅ | ทุก service ที่เขียนข้อมูลเรียก `requirePermission` ฝั่ง server ไม่พึ่งการซ่อนปุ่ม | integration test ทุกโมดูลมีกรณี FORBIDDEN |
| ✅ | หน้าที่ไม่มีสิทธิ์ตอบ 403 / ไม่ล็อกอินตอบ 401 | `auth/page-guard.test.ts`, E2E (viewer ได้ 403 ที่ `/bills/new`, `/prices/import`) |
| ✅ | ทุก query ผูก `organization_id` ของผู้ใช้ — เปิดบิล/ราคาขององค์กรอื่นด้วย id ไม่ได้ | ตรวจโค้ดใน security review |
| ✅ | บทบาท VIEWER อ่านอย่างเดียว | `permissions.test.ts` |
| ✅ | ยกเลิกบิลที่ยืนยันแล้วต้องมีสิทธิ์ยืนยัน แม้ถูกยืนยันระหว่างกดยกเลิก | integration test จำลองการแข่งกันสองการเชื่อมต่อ |
| ✅ | ล็อกอินด้วยอีเมลอย่างเดียว (dev) ปิดตายเมื่อ `NODE_ENV=production` | `lib/supabase/config.ts`; ทดสอบ image production แล้ว redirect ไปหน้า login |
| ✅ | จำกัดการเดารหัสผ่าน: ผิด 10 ครั้ง/บัญชี และ 50 ครั้ง/IP ใน 15 นาที (นับเฉพาะที่ผิด) | `rate-limit.test.ts`; ทดสอบจริงบน dev server |
| ⚠️ | ตัวนับ rate limit อยู่ในหน่วยความจำของ process — ถ้ารันหลาย instance ต้องย้ายไป Redis/Postgres | ดู limitations |
| ⚠️ | IP ของผู้ใช้อ่านจาก `X-Forwarded-For` ตัวสุดท้าย — **ต้องมี reverse proxy ข้างหน้าเสมอ** | `docs/deploy-docker.md` |

## ข้อมูลเข้า (OWASP A03)

| | รายการ | หลักฐาน |
| --- | --- | --- |
| ✅ | ทุก action/route ตรวจด้วย Zod ก่อนถึง service; จำนวนแถวต่อบิล/ไฟล์มีเพดาน | `schemas/*` |
| ✅ | SQL ผ่าน Drizzle (parameterized) — ไม่มีการต่อสตริง SQL จากข้อมูลผู้ใช้ | drizzle-orm 0.45.4 (แก้ช่องโหว่ identifier escaping แล้ว) |
| ✅ | วันที่ต้องเป็นวันจริง (2026-13-01 ถูกปฏิเสธ ไม่ใช่ 500) | `date.test.ts` |
| ✅ | ไฟล์อัปโหลด: ตรวจชนิดจากเนื้อไฟล์, จำกัด 5 MB/10,000 แถว, ปฏิเสธ DOCTYPE/ENTITY (XXE), ไม่เก็บไฟล์, ไม่แก้ไฟล์ต้นฉบับ | `excel.test.ts` |
| ✅ | กัน formula injection ใน Excel/CSV ที่ส่งออก (`=`,`+`,`-`,`@`, tab, CR นำหน้า → ใส่ `'`) | `excel.test.ts`, E2E |
| ✅ | React escape ข้อความทุกจุด ไม่มี `dangerouslySetInnerHTML` ในโมดูลใหม่ | ตรวจโค้ด |
| ✅ | ชื่อไฟล์ใน `Content-Disposition` ตัดอักขระที่ไม่ใช่ ASCII ออก | `order-bill-service.ts` |

## ความถูกต้องของข้อมูล

| | รายการ | หลักฐาน |
| --- | --- | --- |
| ✅ | ทุกการบันทึกเป็น transaction เดียว ล้มบรรทัดเดียว rollback ทั้งเอกสาร | integration test |
| ✅ | Optimistic lock (`version`) กันการเขียนทับ | integration test |
| ✅ | Unique index กันบิลซ้ำ/รายการซ้ำในระดับฐานข้อมูล | integration test |
| ✅ | เงินและจำนวนเป็น `numeric(18,4)` คำนวณแบบจำนวนเต็ม ไม่ใช้ float | `quantity.test.ts` |
| ✅ | Audit log เก็บ before/after และ **แก้/ลบ/TRUNCATE ไม่ได้ในระดับฐานข้อมูล** (ยกเว้นฐานทดสอบ) | `audit-log-append-only.integration.test.ts`; ทดสอบ `DELETE` บนฐาน dev ถูกปฏิเสธ |
| ✅ | เทสใช้ฐานข้อมูลแยก (ชื่อต้องมี `test`) ไม่ปนข้อมูลจริง | `test-database-url.ts` |

## Secrets และการตั้งค่า

| | รายการ | หลักฐาน |
| --- | --- | --- |
| ✅ | ไม่มี secret ในโค้ด; `.env*` อยู่ใน `.gitignore` และ `.dockerignore` | ตรวจ repo |
| ✅ | Docker image ไม่มี secret: ค่า `NEXT_PUBLIC_*` เป็นค่าสาธารณะ, CA ของ proxy ส่งผ่าน build secret | `Dockerfile` |
| ✅ | error ที่ไม่คาดคิดไม่ส่งรายละเอียดฐานข้อมูล/parser ถึงผู้ใช้ | `errors.test.ts`, `excel.test.ts` |
| ✅ | ผู้ช่วย AI ส่งข้อมูลออกนอกระบบ **เฉพาะเมื่อผู้ดูแลตั้ง `ANTHROPIC_API_KEY`** เท่านั้น; ไม่ตั้ง = โหมดในระบบ ไม่มีข้อมูลออก | README หัวข้อ 15 |

## โครงสร้างพื้นฐาน

| | รายการ | หลักฐาน |
| --- | --- | --- |
| ✅ | Security headers: `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS (production) | `curl -I` บน image production |
| ✅ | ไม่เปิดเผย `X-Powered-By` | `next.config.ts` |
| ✅ | Container รันด้วยผู้ใช้ non-root; Postgres ไม่เปิดพอร์ตออก; app ฟังเฉพาะ 127.0.0.1 | `docker-compose.yml` |
| ✅ | การเขียนข้อมูลผ่าน Server Action (Next.js ตรวจ Origin กัน CSRF); cookie `httpOnly`, `sameSite=lax` | |
| ✅ | สำรอง/กู้คืนมีสคริปต์ ตรวจไฟล์ ยืนยันชื่อฐาน และสำรองก่อนกู้ | ทดสอบจริง (`docs/backup-restore.md`) |
| ⬜ | Content-Security-Policy | ยังไม่ตั้ง — Next.js ต้องใช้ nonce ต่อ request ควรทำพร้อมทดสอบทุกหน้า |
| ⬜ | สแกนช่องโหว่ของ image (Trivy ฯลฯ) ใน CI | ยังไม่มี CI |

## Dependency (`npm audit --omit=dev`, 6 ธ.ค. 2569)

ปิดแล้ว: next 15.5.29 (RCE/cache poisoning), drizzle-orm 0.45.4 (SQL injection) — เหลือ 10 รายการ (2 high, 8 moderate) ที่ยอมรับความเสี่ยงชั่วคราว

| แพ็กเกจ | ทำไมยังไม่แก้ | ผลกระทบกับระบบนี้ |
| --- | --- | --- |
| `postcss` (high, มากับ next) | ต้องขึ้น Next 16 (breaking) | ใช้ตอน build CSS ของเราเอง ไม่ประมวลผล CSS จากผู้ใช้ |
| `zod` < 4.6.6 (high, memory) | zod 4 เปลี่ยน API ทั้งโปรเจกต์ | ทุก array มี `.max()` และ body จำกัด 6 MB — ลดโอกาสแต่ยังควรอัปเกรด |
| `uuid`, `glob`, `archiver*`, `zip-stream`, `rimraf` (moderate, มากับ exceljs) | fix ที่ npm เสนอคือ *ลด* exceljs ไป 3.4 | เส้นทางที่มีช่องโหว่ (uuid ที่รับ buffer, glob ignore) ไม่ถูกเรียกจากโค้ดเรา |

แผน: อัปเกรด Next 16 + zod 4 เป็นงานแยกพร้อมรันเทสทั้งหมด

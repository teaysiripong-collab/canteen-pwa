# ติดตั้งด้วย Docker (เซิร์ฟเวอร์ภายในองค์กร)

ใช้เมื่อต้องการรันระบบบนเครื่องขององค์กรเอง (ทางเลือกอีกทางคือ Vercel + Supabase ใน README หัวข้อ 26)

## สิ่งที่ต้องมี

- Linux ที่ติดตั้ง Docker Engine 24+ และ Docker Compose v2
- โดเมนภายใน/ภายนอก และ reverse proxy ที่ทำ HTTPS (แนะนำ Caddy — ออกใบรับรองให้เอง)
- โปรเจกต์ Supabase สำหรับการล็อกอิน (production ปิดการล็อกอินด้วยอีเมลอย่างเดียวไว้ถาวร)

## ขั้นตอน

```bash
git clone <repo> canteen && cd canteen
cp .env.docker.example .env
chmod 600 .env
# แก้ .env: POSTGRES_PASSWORD (สุ่มยาว ๆ: openssl rand -base64 32), ADMIN_EMAIL, ORG_NAME,
#          NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
docker compose up -d --build
docker compose ps            # db = healthy, migrate = exited (0), app = healthy
curl http://127.0.0.1:3000/api/health
```

สิ่งที่เกิดขึ้นตอน `up`

1. `db` — PostgreSQL 16 เก็บข้อมูลใน volume `canteen_pgdata` ไม่เปิดพอร์ตออกนอกเครื่อง
2. `migrate` — รัน migration ทั้งหมด แล้ว `bootstrap` (หน่วยนับ บทบาท กะ ช่วงเวลาบิล ค่าตั้งต้น และผู้ดูแลระบบคนแรกตาม `ADMIN_EMAIL`) แล้วจบ รันซ้ำทุกครั้งที่ deploy ได้อย่างปลอดภัย
3. `app` — เริ่มหลัง migrate สำเร็จเท่านั้น รันด้วยผู้ใช้ที่ไม่ใช่ root ฟังที่ `127.0.0.1:3000`

จากนั้นสร้างผู้ใช้ใน Supabase Auth ด้วยอีเมลเดียวกับ `ADMIN_EMAIL` ล็อกอิน แล้วเพิ่มสถานที่ วัตถุดิบ และผู้ใช้คนอื่นในระบบ **ห้ามรัน `db:seed` บนฐานข้อมูลจริง** (seed ใส่ข้อมูลตัวอย่าง)

## HTTPS (ตัวอย่าง Caddy)

```
canteen.example.co.th {
    reverse_proxy 127.0.0.1:3000
}
```

reverse proxy ต้องส่ง `X-Forwarded-For` (Caddy/nginx ส่งให้อยู่แล้ว) — ระบบใช้ค่านี้จำกัดจำนวนครั้งล็อกอิน ห้ามเปิดพอร์ต 3000 หรือ 5432 ออกอินเทอร์เน็ตตรง ๆ

## อัปเดตเวอร์ชัน

```bash
scripts/backup.sh            # หรือคำสั่ง docker ใน backup-restore.md — สำรองก่อนเสมอ
git pull
docker compose up -d --build # migrate รันก่อน app ให้อัตโนมัติ
```

## เครือข่ายที่มี proxy ขององค์กร

ถ้า `npm ci` ใน build ล้มเพราะ proxy ที่ตรวจ HTTPS ให้ส่งใบรับรองของ proxy เป็น build secret (ไม่ถูกเก็บใน image)

```bash
docker build --secret id=npm_ca,src=company-ca.crt --build-arg HTTPS_PROXY=http://proxy:8080 --target runner -t canteen-app .
```

## แยกสภาพแวดล้อม

| | dev | test | prod |
| --- | --- | --- | --- |
| ฐานข้อมูล | `DATABASE_URL` ใน `.env.local` (เช่น `canteen_dev`) | `TEST_DATABASE_URL` (ชื่อต้องมีคำว่า `test`) — integration/E2E ใช้ตัวนี้เท่านั้น | Postgres ใน Docker หรือ Supabase |
| ล็อกอิน | `ALLOW_DEV_AUTH=true` ได้ | ใช้ dev auth กับฐานทดสอบ | Supabase Auth เท่านั้น (dev auth ปิดตายเมื่อ `NODE_ENV=production`) |
| ข้อมูล | `npm run db:seed` | migrate + seed อัตโนมัติก่อนเทส | `bootstrap` เท่านั้น |

## สิ่งที่ทดสอบจริงแล้ว

build image ทั้ง `migrator` และ `runner` สำเร็จ, `docker compose up` ได้ db healthy → migrate exit 0 (สร้างผู้ดูแลระบบ) → app healthy, `/api/health` ตอบ `{"status":"ok","database":"up"}` และ header มี `Strict-Transport-Security`, `X-Frame-Options: DENY` (ทดสอบ 6 ธ.ค. 2569 บน Docker 29.9 / Compose 5.7)

import ExcelJS from "exceljs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * The daily bill, end to end, as the canteen manager does it: import this month's prices from
 * Excel, write a bill with "30+20" quantities, let the checks catch a missing price, confirm,
 * download the Excel copy, and cancel it again. Runs against the test database (see
 * playwright.config.ts) with the seeded @canteen.local accounts.
 */

async function signInAs(context: BrowserContext, email: string) {
  // ALLOW_DEV_AUTH sign-in: the cookie the login form would set. Never enabled in production.
  await context.addCookies([{ name: "canteen_dev_user", value: email, url: test.info().project.use.baseURL! }]);
}

async function priceWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("ราคา");
  sheet.addRow(["ใบเสนอราคาวัตถุดิบ"]);
  sheet.addRow(["ลำดับ", "รายการ", "หน่วย", "ราคา"]);
  sheet.addRow(["", "ผักสด", "", ""]);
  sheet.addRow([1, "ใบ กะเพรา", "กก.", 80]);
  sheet.addRow([2, "ไก่บด", "กิโล", 106]);
  sheet.addRow([3, "กระเทียม", "กก.", 90]);
  sheet.addRow([4, "กระเทียม", "กก.", 95]);
  sheet.addRow([5, '=HYPERLINK("http://x","คลิก")', "กก.", 1]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function pick(page: Page, trigger: string, option: string) {
  await page.locator(trigger).click();
  await page.getByRole("option", { name: new RegExp(`^${option}`) }).first().click();
}

test("manager imports prices, writes, checks, confirms, exports and cancels a bill", async ({ page, context }) => {
  await signInAs(context, "manager@canteen.local");

  // --- price import: preview first, nothing saved until the button --------------------------
  await page.goto("/prices/import");
  await page.waitForLoadState("networkidle");
  await page.setInputFiles("#price-file", {
    name: "ราคา-ทดสอบ.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await priceWorkbook(),
  });
  await page.getByRole("button", { name: "อ่านไฟล์", exact: true }).click();
  await expect(page.getByText("3. ตรวจผลก่อนบันทึก")).toBeVisible();
  // Two prices for one name are both refused rather than one picked silently.
  await expect(page.getByText(/ชื่อซ้ำแต่ราคาต่างกัน/).first()).toBeVisible();
  // The formula-looking name matches nothing and is not saved.
  await expect(page.getByRole("button", { name: "บันทึก 2 ราคา" })).toBeEnabled();
  await page.getByLabel("ใช้ตั้งแต่วันที่").fill("2026-01-01");
  await page.getByRole("button", { name: "บันทึก 2 ราคา" }).click();
  await page.waitForURL(/\/prices\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("cell", { name: "฿106.00" })).toBeVisible();

  // --- the bill ------------------------------------------------------------------------------
  await page.goto("/bills/new");
  await page.waitForLoadState("networkidle");
  const day = String(1 + Math.floor(Math.random() * 28)).padStart(2, "0");
  const month = String(1 + Math.floor(Math.random() * 12)).padStart(2, "0");
  await page.locator("#bill-date").fill(`2027-${month}-${day}`);
  await page.locator("#bill-slot").selectOption({ index: 1 + Math.floor(Math.random() * 6) });

  await pick(page, "#add-menu", "ผัดกะเพราไก่");
  const addItem = page.locator('button[id^="add-"]:not(#add-menu)').first();
  for (const item of ["ไก่บด", "ใบกะเพรา", "กระเทียม"]) await pick(page, `#${await addItem.getAttribute("id")}`, item);

  const quantities = page.locator('input[placeholder="30+20"]');
  await quantities.nth(0).fill("30+20");
  await expect(page.getByText("เช้า 30 · ดึก 20 = 50")).toBeVisible();
  await quantities.nth(1).fill("3+2");
  await quantities.nth(2).fill("2+1");
  await quantities.nth(2).fill("2+x");
  await expect(page.getByText(/จำนวนไม่ถูกต้อง 1 แถว/)).toBeVisible();
  await quantities.nth(2).fill("2+1");

  await page.getByRole("button", { name: "สร้างบิล" }).click();
  await page.waitForURL(/\/bills\/[0-9a-f-]{36}$/);

  // Garlic had two prices in the file, so it has none: confirming is blocked and says why.
  await expect(page.getByText("ต้องแก้ก่อนยืนยัน")).toBeVisible();
  await expect(page.getByText(/กระเทียม: ไม่มีราคา/)).toBeVisible();
  await expect(page.getByRole("button", { name: "ยืนยันบิล" })).toBeDisabled();

  // A typed price unblocks it, with a warning that it was typed.
  await page.locator('input[id^="price-"]').nth(2).fill("92");
  await page.getByRole("button", { name: "บันทึกร่าง" }).click();
  await expect(page.getByText(/กรอกเอง ไม่มีในรายการราคาให้เทียบ/)).toBeVisible();
  await page.getByRole("button", { name: "ยืนยันบิล" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /ยืนยัน/ }).last().click();
  await expect(page.getByText("ยืนยันแล้ว").first()).toBeVisible();
  await expect(page.getByText("฿5,976.00").first()).toBeVisible();

  // --- Excel copy: numbers stay numbers --------------------------------------------------------
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Excel" }).click()]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await download.path());
  const rows = workbook.worksheets[0]!.getSheetValues().filter(Boolean) as unknown[][];
  const chicken = rows.find((row) => row.includes("ไก่บด"))!;
  expect(chicken).toContain(50);
  expect(chicken).toContain(5300);

  // --- cancel, so the next run can use the slot again ----------------------------------------
  await page.getByRole("button", { name: "ยกเลิกบิล" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("ทดสอบอัตโนมัติ");
  await page.getByRole("dialog").getByRole("button", { name: /ยกเลิกบิล/ }).click();
  await expect(page.getByText(/ยกเลิกแล้ว — เหตุผล: ทดสอบอัตโนมัติ/)).toBeVisible();
});

test("a viewer can read bills but not write them", async ({ page, context }) => {
  await signInAs(context, "viewer@canteen.local");
  expect((await page.goto("/bills/new"))!.status()).toBe(403);
  expect((await page.goto("/prices/import"))!.status()).toBe(403);
  expect((await page.goto("/bills"))!.status()).toBe(200);
  await expect(page.getByRole("link", { name: /ทำบิลใหม่/ })).toHaveCount(0);
});

test("the bill editor fits a phone @mobile", async ({ page, context }) => {
  await signInAs(context, "store@canteen.local");
  await page.goto("/bills/new");
  await page.waitForLoadState("networkidle");
  await pick(page, "#add-menu", "ผัดกะเพราไก่");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.getByRole("button", { name: "สร้างบิล" })).toBeInViewport();
});

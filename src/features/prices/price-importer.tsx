"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DatePicker, Field, Input, Select } from "@/components/ui/field";
import { StatusBadge } from "@/components/ui/status-badge";
import { FormAlert } from "@/components/ui/states";
import type { ImportRow } from "@/lib/excel/price-import";
import type { PriceImportPreview } from "@/services/price-list-service";
import { createPriceListAction, previewPriceImportAction } from "./actions";

type Preview = PriceImportPreview & { fileName: string };
type Filter = "ALL" | "ERROR" | "OK" | "SKIP";

const columnLetter = (index: number) =>
  index < 26 ? String.fromCharCode(65 + index) : `${String.fromCharCode(64 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`;

/**
 * Three steps on one page: choose the file, check what the system understood, save. Nothing is
 * written until the last button, and leaving the page at any point discards the upload.
 */
export function PriceImporter({ defaultEffectiveFrom }: { defaultEffectiveFrom: string }) {
  const router = useRouter();
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [mapping, setMapping] = React.useState({ name: "", unit: "", price: "", code: "", startRow: "2" });
  const [nameTh, setNameTh] = React.useState("");
  const [effectiveFrom, setEffectiveFrom] = React.useState(defaultEffectiveFrom);
  const [filter, setFilter] = React.useState<Filter>("ALL");
  const [error, setError] = React.useState<string | null>(null);
  const [reading, startReading] = React.useTransition();
  const [saving, startSaving] = React.useTransition();

  React.useEffect(() => {
    if (!preview) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [preview]);

  const read = (withMapping: boolean) => {
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError("กรุณาเลือกไฟล์");
      return;
    }
    setError(null);
    const form = new FormData();
    form.set("file", file);
    if (withMapping) {
      for (const [key, value] of Object.entries(mapping)) form.set(key, value);
    }
    startReading(async () => {
      const result = await previewPriceImportAction(form);
      if (!result.ok) {
        setPreview(null);
        setError(result.message);
        return;
      }
      setPreview(result.data);
      if (result.data.mapping) {
        setMapping({
          name: String(result.data.mapping.name),
          unit: String(result.data.mapping.unit),
          price: String(result.data.mapping.price),
          code: result.data.mapping.code === undefined ? "" : String(result.data.mapping.code),
          startRow: String(result.data.mapping.startRow),
        });
      }
      if (!nameTh) setNameTh(`ราคาวัตถุดิบ ${file.name.replace(/\.[^.]+$/, "")}`.slice(0, 120));
    });
  };

  const okRows = preview?.result?.rows.filter((row) => row.status === "OK") ?? [];

  const save = () => {
    if (!preview?.result) return;
    setError(null);
    startSaving(async () => {
      const result = await createPriceListAction({
        nameTh,
        effectiveFrom,
        sourceFileName: preview.fileName,
        lines: okRows.map((row) => ({
          itemId: row.itemId,
          unitId: row.unitId,
          unitPrice: row.unitPrice,
          sourceName: row.name,
          sourceRow: row.row,
        })),
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setPreview(null);
      router.push(`/prices/${result.data.priceListId}`);
    });
  };

  const cancel = () => {
    setPreview(null);
    setError(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const columns = Array.from({ length: Math.max(preview?.columnCount ?? 0, 1) }, (_, index) => index);
  const shown: ImportRow[] = (preview?.result?.rows ?? []).filter((row) => filter === "ALL" || row.status === filter);

  return (
    <div className="flex flex-col gap-4 pb-28">
      {error ? <FormAlert message={error} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>1. เลือกไฟล์ราคา</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="ไฟล์ Excel (.xlsx หรือ .xls แบบ XML)" htmlFor="price-file" className="flex-1">
            <Input
              ref={fileRef}
              id="price-file"
              type="file"
              accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className="pt-2"
              onChange={() => setPreview(null)}
            />
          </Field>
          <Button onClick={() => read(false)} loading={reading} variant="secondary">
            อ่านไฟล์
          </Button>
        </CardContent>
      </Card>

      {preview ? (
        <Card>
          <CardHeader>
            <CardTitle>2. ตรวจคอลัมน์ ({preview.fileName} · แผ่นงาน {preview.sheetName})</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="overflow-x-auto rounded-[var(--radius-control)] border border-border">
              <table className="w-full text-xs">
                <thead className="bg-surface-muted text-ink-muted">
                  <tr>
                    <th className="px-2 py-1 text-left font-medium">แถว</th>
                    {columns.map((column) => (
                      <th key={column} className="px-2 py-1 text-left font-medium">
                        {columnLetter(column)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((row, index) => (
                    <tr key={index} className="border-t border-border">
                      <td className="px-2 py-1 text-ink-muted">{index + 1}</td>
                      {columns.map((column) => (
                        <td key={column} className="max-w-48 truncate px-2 py-1">
                          {row[column] ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {!preview.mapping ? (
              <p className="text-sm text-warning">หาแถวหัวตาราง (รายการ / หน่วย / ราคา) ไม่เจอ — เลือกคอลัมน์เองด้านล่าง</p>
            ) : null}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {(
                [
                  ["name", "คอลัมน์ชื่อ", true],
                  ["unit", "คอลัมน์หน่วย", true],
                  ["price", "คอลัมน์ราคา", true],
                  ["code", "คอลัมน์รหัส", false],
                ] as const
              ).map(([key, label, required]) => (
                <Field key={key} label={label} htmlFor={`map-${key}`} required={required}>
                  <Select
                    id={`map-${key}`}
                    value={mapping[key]}
                    onChange={(event) => setMapping((current) => ({ ...current, [key]: event.target.value }))}
                  >
                    <option value="">{required ? "เลือก" : "ไม่มี"}</option>
                    {columns.map((column) => (
                      <option key={column} value={column}>
                        {columnLetter(column)}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
              <Field label="เริ่มที่แถว" htmlFor="map-start" required>
                <Input
                  id="map-start"
                  inputMode="numeric"
                  value={mapping.startRow}
                  onChange={(event) => setMapping((current) => ({ ...current, startRow: event.target.value }))}
                />
              </Field>
            </div>
            <div>
              <Button
                variant="secondary"
                onClick={() => read(true)}
                loading={reading}
                disabled={mapping.name === "" || mapping.unit === "" || mapping.price === ""}
              >
                อ่านใหม่ตามคอลัมน์ที่เลือก
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {preview?.result ? (
        <Card>
          <CardHeader>
            <CardTitle>3. ตรวจผลก่อนบันทึก</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2" role="group" aria-label="กรองแถว">
              {(
                [
                  ["ALL", `ทั้งหมด ${preview.result.rows.length}`, "muted"],
                  ["OK", `พร้อมบันทึก ${preview.result.okCount}`, "success"],
                  ["ERROR", `ผิดพลาด ${preview.result.errorCount}`, "critical"],
                  ["SKIP", `ข้าม ${preview.result.skipCount}`, "muted"],
                ] as const
              ).map(([value, label, tone]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  className={filter === value ? "rounded-full ring-2 ring-brand ring-offset-1" : "rounded-full"}
                >
                  <StatusBadge tone={tone}>{label}</StatusBadge>
                </button>
              ))}
            </div>

            {preview.result.errorCount > 0 ? (
              <p className="text-sm text-ink-muted">
                แถวที่ผิดพลาดจะไม่ถูกบันทึก แก้ในไฟล์ (หรือแก้ชื่อวัตถุดิบในระบบ) แล้วอ่านไฟล์ใหม่ หรือบันทึกเฉพาะแถวที่พร้อมก่อนก็ได้
              </p>
            ) : null}

            <div className="max-h-[28rem] overflow-auto rounded-[var(--radius-control)] border border-border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-surface-muted text-xs text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">แถว</th>
                    <th className="px-3 py-2 text-left font-medium">ในไฟล์</th>
                    <th className="px-3 py-2 text-left font-medium">ตรงกับวัตถุดิบ</th>
                    <th className="px-3 py-2 text-right font-medium">ราคา</th>
                    <th className="px-3 py-2 text-left font-medium">ผล</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.row} className="border-t border-border align-top">
                      <td className="px-3 py-1.5 tabular-nums text-ink-muted">{row.row}</td>
                      <td className="px-3 py-1.5">
                        {row.name} <span className="text-ink-muted">{row.unitText}</span>
                      </td>
                      <td className="px-3 py-1.5">
                        {row.itemName ?? "—"} {row.unitName ? <span className="text-ink-muted">/{row.unitName}</span> : null}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{row.unitPrice ?? row.priceText}</td>
                      <td className="px-3 py-1.5">
                        {row.status === "OK" ? (
                          <StatusBadge tone="success">พร้อม</StatusBadge>
                        ) : (
                          <span className={row.status === "ERROR" ? "text-critical" : "text-ink-muted"}>{row.message}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="ชื่อรายการราคา" htmlFor="list-name" required>
                <Input id="list-name" value={nameTh} maxLength={120} onChange={(event) => setNameTh(event.target.value)} />
              </Field>
              <Field label="ใช้ตั้งแต่วันที่" htmlFor="list-from" required hint="บิลตั้งแต่วันนี้เป็นต้นไปจะใช้ราคานี้ บิลที่ยืนยันแล้วไม่เปลี่ยน">
                <DatePicker id="list-from" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} />
              </Field>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {preview?.result ? (
        <div className="fixed inset-x-0 bottom-16 z-20 border-t border-border bg-surface p-3 lg:bottom-0 lg:left-[var(--sidebar-width,16rem)]">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
            <Button variant="ghost" onClick={cancel} disabled={saving}>
              ยกเลิกการนำเข้า
            </Button>
            <Button
              size="lg"
              className="shrink-0 whitespace-nowrap"
              onClick={save}
              loading={saving}
              disabled={okRows.length === 0 || nameTh.trim() === "" || effectiveFrom === ""}
            >
              บันทึก {okRows.length} ราคา
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

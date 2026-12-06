"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox, DatePicker, Field, Input, NumberInput, Select } from "@/components/ui/field";
import { SearchSelect } from "@/components/ui/search-select";
import { FormAlert } from "@/components/ui/states";
import { parsePeriodQuantities, PERIOD_QUANTITY_ERROR_MESSAGES_TH } from "@/lib/bom/period-quantity";
import { formatMoney } from "@/lib/quantity";
import type { BillEditorOptions } from "@/repositories/order-bill-repository";
import { saveOrderBillAction } from "./actions";

export type EditorLine = {
  key: string;
  menuId: string | null;
  itemId: string;
  unitId: string;
  supplierId: string | null;
  quantities: string;
  /** Blank = take the list price on save. */
  unitPrice: string;
  deliveryNote: string;
  deliverPreviousDay: boolean;
};

export type EditorState = {
  locationId: string;
  billDate: string;
  slotId: string;
  note: string;
  lines: EditorLine[];
};

const OTHER_GROUP = "__other__";

/**
 * The bill editor. Lines are grouped by menu the way the paper bill is; "อื่น ๆ" is the
 * group for kitchen stock that belongs to no single menu.
 *
 * Quantities are typed in the kitchen's shorthand and read back underneath as words, so
 * "30+20" is seen as "เช้า 30 · ดึก 20" before it is saved. Prices left blank are taken from
 * the price list on save; the list price is shown as the placeholder.
 */
export function BillEditor({
  billId,
  version,
  initial,
  options,
  menuNames,
  savedLabel,
}: {
  billId?: string;
  version?: number;
  initial: EditorState;
  options: BillEditorOptions;
  /** Names of menus already on the bill, including any that have since been switched off. */
  menuNames: Record<string, string>;
  /** "บันทึกล่าสุด 14:05" — shown while nothing has changed since. */
  savedLabel?: string;
}) {
  const router = useRouter();
  const [state, setState] = React.useState<EditorState>(initial);
  const [dirty, setDirty] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();

  const itemById = React.useMemo(() => new Map(options.items.map((item) => [item.id, item])), [options.items]);
  const allMenuNames = React.useMemo(() => {
    const names: Record<string, string> = { ...menuNames };
    for (const menu of options.menus) names[menu.id] = menu.nameTh;
    return names;
  }, [menuNames, options.menus]);

  // Leaving with unsaved changes asks first (the browser shows its own wording).
  React.useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const update = (patch: Partial<EditorState>) => {
    setState((current) => ({ ...current, ...patch }));
    setDirty(true);
  };

  const updateLine = (key: string, patch: Partial<EditorLine>) => {
    setState((current) => ({
      ...current,
      lines: current.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    }));
    setDirty(true);
  };

  const groups = React.useMemo(() => {
    const order: string[] = [];
    const byGroup = new Map<string, EditorLine[]>();
    for (const line of state.lines) {
      const group = line.menuId ?? OTHER_GROUP;
      if (!byGroup.has(group)) {
        byGroup.set(group, []);
        order.push(group);
      }
      byGroup.get(group)!.push(line);
    }
    return order.map((group) => ({ group, lines: byGroup.get(group)! }));
  }, [state.lines]);

  const [extraGroups, setExtraGroups] = React.useState<string[]>([]);
  const visibleGroups = [
    ...groups,
    ...extraGroups
      .filter((group) => !groups.some((entry) => entry.group === group))
      .map((group) => ({ group, lines: [] as EditorLine[] })),
  ];

  const addMenu = (menuId: string) => {
    if (!menuId) return;
    if (!visibleGroups.some((entry) => entry.group === menuId)) {
      setExtraGroups((current) => [...current, menuId]);
    }
  };

  const listPriceFor = (itemId: string, unitId: string): string | null =>
    options.listPrices[itemId]?.find((quote) => quote.unitId === unitId)?.unitPrice ?? null;

  const addItem = (group: string, itemId: string) => {
    if (!itemId) return;
    const menuId = group === OTHER_GROUP ? null : group;
    if (state.lines.some((line) => line.menuId === menuId && line.itemId === itemId)) {
      setError("มีวัตถุดิบนี้ในเมนูนี้แล้ว — แก้จำนวนในแถวเดิมแทน");
      return;
    }
    const item = itemById.get(itemId);
    if (!item) return;
    // Prefer the unit the price list quotes, so the line is priced without extra work.
    const quotedUnit = options.listPrices[itemId]?.[0]?.unitId;
    setError(null);
    update({
      lines: [
        ...state.lines,
        {
          key: crypto.randomUUID(),
          menuId,
          itemId,
          unitId: quotedUnit ?? item.purchaseUnitId,
          supplierId: item.preferredSupplierId,
          quantities: "",
          unitPrice: "",
          deliveryNote: "",
          deliverPreviousDay: false,
        },
      ],
    });
  };

  const removeLine = (key: string) => update({ lines: state.lines.filter((line) => line.key !== key) });

  const parsed = (line: EditorLine) => parsePeriodQuantities(line.quantities, options.periods.length);

  const lineAmount = (line: EditorLine): number | null => {
    const result = parsed(line);
    if (!result.ok) return null;
    const price = line.unitPrice !== "" ? Number(line.unitPrice) : Number(listPriceFor(line.itemId, line.unitId) ?? NaN);
    if (!Number.isFinite(price)) return null;
    return Number(result.data.total) * price;
  };

  const total = state.lines.reduce((sum, line) => sum + (lineAmount(line) ?? 0), 0);
  const invalidCount = state.lines.filter((line) => !parsed(line).ok).length;

  const canSave =
    state.locationId !== "" && state.slotId !== "" && state.billDate !== "" && invalidCount === 0 && !pending;

  const save = () => {
    setError(null);
    startTransition(async () => {
      const result = await saveOrderBillAction(
        {
          locationId: state.locationId,
          billDate: state.billDate,
          slotId: state.slotId,
          note: state.note,
          lines: state.lines.map((line) => ({
            menuId: line.menuId,
            itemId: line.itemId,
            unitId: line.unitId,
            supplierId: line.supplierId,
            quantities: line.quantities,
            unitPrice: line.unitPrice,
            deliveryNote: line.deliveryNote,
            deliverPreviousDay: line.deliverPreviousDay,
          })),
        },
        billId,
        version,
      );

      if (!result.ok) {
        setError(result.message);
        return;
      }
      setDirty(false);
      if (!billId) {
        router.push(`/bills/${result.data.billId}`);
      } else {
        router.refresh();
      }
    });
  };

  const periodNames = options.periods.map((period) => period.nameTh).join("+");

  return (
    <div className="flex flex-col gap-4 pb-32">
      {error ? <FormAlert message={error} /> : null}

      <Card>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <Field label="อาคาร" htmlFor="bill-location" required>
            <Select
              id="bill-location"
              value={state.locationId}
              onChange={(event) => update({ locationId: event.target.value })}
            >
              <option value="">เลือกอาคาร</option>
              {options.locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.nameTh}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="วันที่ใช้ของ" htmlFor="bill-date" required>
            <DatePicker
              id="bill-date"
              value={state.billDate}
              onChange={(event) => update({ billDate: event.target.value })}
            />
          </Field>
          <Field label="ช่วงเวลา" htmlFor="bill-slot" required>
            <Select id="bill-slot" value={state.slotId} onChange={(event) => update({ slotId: event.target.value })}>
              <option value="">เลือกช่วงเวลา</option>
              {options.slots.map((slot) => (
                <option key={slot.id} value={slot.id}>
                  {slot.nameTh}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="หมายเหตุ" htmlFor="bill-note" className="sm:col-span-3">
            <Input
              id="bill-note"
              value={state.note}
              maxLength={500}
              onChange={(event) => update({ note: event.target.value })}
            />
          </Field>
        </CardContent>
      </Card>

      {visibleGroups.map(({ group, lines }) => {
        const groupName = group === OTHER_GROUP ? "อื่น ๆ" : (allMenuNames[group] ?? "เมนู");
        const groupTotal = lines.reduce((sum, line) => sum + (lineAmount(line) ?? 0), 0);
        return (
          <Card key={group}>
            <CardContent className="flex flex-col gap-3">
              <div className="flex items-baseline justify-between gap-3 border-b border-border pb-2">
                <h2 className="font-semibold text-ink">{groupName}</h2>
                <span className="text-sm tabular-nums text-ink-muted">{formatMoney(groupTotal)}</span>
              </div>

              {lines.length > 0 ? (
                <div
                  className="hidden gap-2 px-1 text-xs font-medium text-ink-muted lg:grid lg:grid-cols-[minmax(9rem,2fr)_8rem_8.5rem_minmax(8rem,1.2fr)_6.5rem_6rem_2.25rem]"
                  aria-hidden
                >
                  <span>วัตถุดิบ</span>
                  <span>จำนวน ({periodNames})</span>
                  <span>หน่วย</span>
                  <span>ผู้ขาย</span>
                  <span className="text-right">ราคา/หน่วย</span>
                  <span className="text-right">เป็นเงิน</span>
                  <span />
                </div>
              ) : null}

              {lines.map((line) => {
                const item = itemById.get(line.itemId);
                const result = parsed(line);
                const listPrice = listPriceFor(line.itemId, line.unitId);
                const amount = lineAmount(line);
                const qtyId = `qty-${line.key}`;
                const preview = result.ok
                  ? `${options.periods
                      .map((period, index) => `${period.nameTh} ${Number(result.data.values[index])}`)
                      .join(" · ")} = ${Number(result.data.total)}`
                  : line.quantities === ""
                    ? "พิมพ์ เช่น 30+20"
                    : PERIOD_QUANTITY_ERROR_MESSAGES_TH[result.error];

                return (
                  <div
                    key={line.key}
                    className="grid grid-cols-2 gap-2 rounded-[var(--radius-control)] bg-surface-muted p-2 lg:grid-cols-[minmax(9rem,2fr)_8rem_8.5rem_minmax(8rem,1.2fr)_6.5rem_6rem_2.25rem] lg:items-start lg:bg-transparent lg:p-1"
                  >
                    <div className="col-span-2 flex items-start justify-between gap-2 lg:col-span-1 lg:pt-2.5">
                      <span className="font-medium text-ink">{item?.nameTh ?? "วัตถุดิบที่ปิดใช้งาน"}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="-mr-2 -mt-2 lg:hidden"
                        aria-label={`ลบ ${item?.nameTh ?? ""}`}
                        onClick={() => removeLine(line.key)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label htmlFor={qtyId} className="text-xs text-ink-muted lg:sr-only">
                        จำนวน ({periodNames})
                      </label>
                      <Input
                        id={qtyId}
                        inputMode="decimal"
                        autoComplete="off"
                        className="tabular-nums"
                        value={line.quantities}
                        placeholder="30+20"
                        aria-invalid={line.quantities !== "" && !result.ok}
                        aria-describedby={`${qtyId}-hint`}
                        onChange={(event) => updateLine(line.key, { quantities: event.target.value })}
                      />
                      <span
                        id={`${qtyId}-hint`}
                        className={
                          line.quantities !== "" && !result.ok ? "text-xs text-critical" : "text-xs text-ink-muted"
                        }
                      >
                        {preview}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label htmlFor={`unit-${line.key}`} className="text-xs text-ink-muted lg:sr-only">
                        หน่วย
                      </label>
                      <Select
                        id={`unit-${line.key}`}
                        value={line.unitId}
                        onChange={(event) => updateLine(line.key, { unitId: event.target.value })}
                      >
                        {options.units
                          .filter((unit) => unit.isActive || unit.id === line.unitId)
                          .map((unit) => (
                            <option key={unit.id} value={unit.id}>
                              {unit.isActive ? unit.nameTh : `${unit.nameTh} (ปิดใช้งาน)`}
                            </option>
                          ))}
                      </Select>
                    </div>

                    <div className="col-span-2 flex flex-col gap-1 lg:col-span-1">
                      <label htmlFor={`supplier-${line.key}`} className="text-xs text-ink-muted lg:sr-only">
                        ผู้ขาย
                      </label>
                      <Select
                        id={`supplier-${line.key}`}
                        value={line.supplierId ?? ""}
                        onChange={(event) => updateLine(line.key, { supplierId: event.target.value || null })}
                      >
                        <option value="">ไม่ระบุ</option>
                        {options.suppliers
                          .filter((supplier) => supplier.isActive || supplier.id === line.supplierId)
                          .map((supplier) => (
                            <option key={supplier.id} value={supplier.id}>
                              {supplier.isActive ? supplier.nameTh : `${supplier.nameTh} (ปิดใช้งาน)`}
                            </option>
                          ))}
                      </Select>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label htmlFor={`price-${line.key}`} className="text-xs text-ink-muted lg:sr-only">
                        ราคา/หน่วย
                      </label>
                      <NumberInput
                        id={`price-${line.key}`}
                        min={0}
                        value={line.unitPrice}
                        placeholder={listPrice ? String(Number(listPrice)) : "ไม่มีราคา"}
                        onChange={(event) => updateLine(line.key, { unitPrice: event.target.value })}
                      />
                      {line.unitPrice === "" ? (
                        <span className={listPrice ? "text-xs text-ink-muted" : "text-xs text-critical"}>
                          {listPrice ? "ตามรายการราคา" : "ไม่มีในรายการราคา"}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-col justify-start gap-1 text-right lg:pt-2.5">
                      <span className="text-xs text-ink-muted lg:sr-only">เป็นเงิน</span>
                      <span className="tabular-nums text-ink">{amount === null ? "—" : formatMoney(amount)}</span>
                    </div>

                    <div className="hidden lg:block">
                      <Button
                        type="button"
                        variant="ghost"
                        size="iconSm"
                        aria-label={`ลบ ${item?.nameTh ?? ""}`}
                        onClick={() => removeLine(line.key)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>

                    <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-2 lg:col-span-7">
                      <Checkbox
                        name={`prev-${line.key}`}
                        label="ส่งล่วงหน้า 1 วัน (ของหมัก)"
                        checked={line.deliverPreviousDay}
                        onChange={(event) =>
                          updateLine(line.key, { deliverPreviousDay: (event.target as HTMLInputElement).checked })
                        }
                      />
                      <div className="flex items-center gap-2">
                        <label htmlFor={`note-${line.key}`} className="text-sm text-ink-muted">
                          หมายเหตุการส่ง
                        </label>
                        <Input
                          id={`note-${line.key}`}
                          className="h-11 w-32 lg:h-9"
                          maxLength={60}
                          placeholder="เช่น 08.00"
                          value={line.deliveryNote}
                          onChange={(event) => updateLine(line.key, { deliveryNote: event.target.value })}
                        />
                      </div>
                      {line.unitPrice !== "" && listPrice && Number(line.unitPrice) !== Number(listPrice) ? (
                        <span className="text-xs text-warning">
                          ราคาต่างจากรายการราคา ({Number(listPrice)} บาท)
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}

              <Field label={`เพิ่มวัตถุดิบใน${groupName}`} htmlFor={`add-${group}`}>
                <SearchSelect
                  id={`add-${group}`}
                  name={`add-${group}`}
                  placeholder="ค้นหาวัตถุดิบแล้วแตะเพื่อเพิ่ม"
                  options={options.items.map((option) => ({ value: option.id, label: option.nameTh, hint: option.code }))}
                  onValueChange={(value) => addItem(group, value)}
                  resetAfterSelect
                />
              </Field>
            </CardContent>
          </Card>
        );
      })}

      <Card>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <Field label="เพิ่มเมนู" htmlFor="add-menu">
            <SearchSelect
              id="add-menu"
              name="add-menu"
              placeholder="ค้นหาเมนู"
              options={options.menus.map((menu) => ({ value: menu.id, label: menu.nameTh, hint: menu.code }))}
              onValueChange={addMenu}
              resetAfterSelect
            />
          </Field>
          <div className="flex items-end">
            <Button
              type="button"
              variant="secondary"
              disabled={visibleGroups.some((entry) => entry.group === OTHER_GROUP)}
              onClick={() => setExtraGroups((current) => [...current, OTHER_GROUP])}
            >
              เพิ่มกลุ่ม &ldquo;อื่น ๆ&rdquo;
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="fixed inset-x-0 bottom-16 z-20 border-t border-border bg-surface p-3 lg:bottom-0 lg:left-[var(--sidebar-width,16rem)]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
          <div className="text-sm" aria-live="polite">
            <p className="text-ink-muted">
              {state.lines.length} รายการ
              {invalidCount > 0 ? ` · จำนวนไม่ถูกต้อง ${invalidCount} แถว` : ""}
              {dirty ? " · ยังไม่บันทึก" : savedLabel ? ` · ${savedLabel}` : ""}
            </p>
            <p className="font-semibold tabular-nums text-ink">รวม {formatMoney(total)}</p>
          </div>
          <Button size="lg" className="shrink-0 whitespace-nowrap" onClick={save} disabled={!canSave || (!dirty && !!billId)} loading={pending}>
            {pending ? "กำลังบันทึก..." : billId ? "บันทึกร่าง" : "สร้างบิล"}
          </Button>
        </div>
      </div>
    </div>
  );
}

import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Card, CardContent } from "@/components/ui/card";
import type { CheckFinding, CheckSeverity } from "@/lib/bill/checks";

const SECTIONS: { severity: CheckSeverity; title: string; tone: StatusTone; hint: string }[] = [
  { severity: "ERROR", title: "ต้องแก้ก่อนยืนยัน", tone: "critical", hint: "ยืนยันบิลไม่ได้จนกว่าจะแก้ครบ" },
  { severity: "WARNING", title: "ควรตรวจ", tone: "warning", hint: "ยืนยันได้ แต่ควรดูให้แน่ใจก่อน" },
  { severity: "INFO", title: "เทียบกับบิลรอบก่อน", tone: "info", hint: "ข้อมูลประกอบ ไม่ต้องแก้" },
];

/**
 * The check results, grouped by what the reader has to do about them. Computed on the server
 * from the last saved state, so the panel says so — edits that are not saved yet are not in it.
 */
export function BillFindings({ findings }: { findings: CheckFinding[] }) {
  if (findings.length === 0) {
    return (
      <Card>
        <CardContent className="flex items-center gap-3">
          <StatusBadge tone="success">ผ่านการตรวจ</StatusBadge>
          <p className="text-sm text-ink-muted">ไม่พบรายการตกหล่น ราคาและหน่วยตรงกับรายการราคา</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-ink-muted">ผลการตรวจคำนวณจากข้อมูลที่บันทึกล่าสุด</p>
        {SECTIONS.map((section) => {
          const rows = findings.filter((finding) => finding.severity === section.severity);
          if (rows.length === 0) return null;
          return (
            <section key={section.severity} aria-label={section.title} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={section.tone}>
                  {section.title} {rows.length}
                </StatusBadge>
                <span className="text-xs text-ink-muted">{section.hint}</span>
              </div>
              <ul className="flex flex-col gap-1.5 text-sm text-ink">
                {rows.map((finding, index) => (
                  <li key={`${finding.code}-${finding.menuId}-${finding.itemId}-${index}`} className="leading-relaxed">
                    {finding.message}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </CardContent>
    </Card>
  );
}

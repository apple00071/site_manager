import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface ActiveProjectPdfRow {
  title: string;
  customer_name?: string;
  status?: string;
  site_engineer: string;
  designer: string;
  start_date?: string;
}

const STATUS_LABELS: Record<string, string> = {
  pending: 'Design Phase',
  in_progress: 'Execution Phase',
  on_hold: 'On Hold',
  handover: 'Handover Phase',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

function formatShortDate(dateStr?: string): string {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function buildSinglePageDoc(
  projects: ActiveProjectPdfRow[],
  monthLabel: string,
  fontSize: number,
  vPad: number
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' }) as any;

  doc.setFontSize(12);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(31, 41, 55);
  doc.text(`Active Projects - ${monthLabel}`, 8, 11);

  const tableBody = projects.map((proj, idx) => [
    String(idx + 1),
    proj.customer_name &&
    proj.customer_name !== proj.title &&
    !proj.title.toLowerCase().includes(proj.customer_name.toLowerCase())
      ? `${proj.title} (${proj.customer_name})`
      : proj.title,
    STATUS_LABELS[proj.status || 'pending'] || proj.status || 'Active',
    proj.site_engineer || 'Not Assigned',
    proj.designer || 'Not Assigned',
    formatShortDate(proj.start_date),
  ]);

  autoTable(doc, {
    startY: 15,
    head: [['S.No', 'Project / Client', 'Phase', 'Site Engineer', 'Designer', 'Start Date']],
    body: tableBody,
    theme: 'grid',
    headStyles: {
      fillColor: [243, 244, 246],
      textColor: [17, 24, 39],
      fontStyle: 'bold',
      fontSize: Math.min(fontSize + 0.5, 9.5),
      cellPadding: { top: Math.max(vPad, 2), bottom: Math.max(vPad, 2), left: 2, right: 2 },
      halign: 'left',
    },
    styles: {
      fontSize,
      cellPadding: { top: vPad, bottom: vPad, left: 2, right: 2 },
      textColor: [31, 41, 55],
      valign: 'middle',
      overflow: 'linebreak',
    },
    columnStyles: {
      0: { cellWidth: 11, halign: 'center' },
      1: { cellWidth: 72 },
      2: { cellWidth: 27 },
      3: { cellWidth: 31 },
      4: { cellWidth: 31 },
      5: { cellWidth: 22, halign: 'center' },
    },
    margin: { top: 15, left: 8, right: 8, bottom: 8 },
  });

  return doc;
}

export function generateActiveProjectsPDF(
  projects: ActiveProjectPdfRow[],
  options: {
    monthLabel: string;
  }
): void {
  const count = Math.max(projects.length, 1);
  // A4 height = 297mm; usable table height = ~274mm (15mm top, 8mm bottom)
  // Header takes ~9mm, leaving ~265mm for N rows.
  let fontSize = count > 35 ? 7.2 : count > 20 ? 8.5 : 9.5;
  const textHeightMm = fontSize * 0.45;
  const targetRowHeight = Math.min(13, 262 / count);
  let vPad = Math.max(0.8, Math.min(4.5, (targetRowHeight - textHeightMm) / 2));

  let doc = buildSinglePageDoc(projects, options.monthLabel, fontSize, vPad);

  // If wrapped project names push onto page 2, step down padding/font until it fits on 1 page
  for (let attempt = 0; attempt < 8 && doc.internal.getNumberOfPages() > 1; attempt++) {
    vPad = Math.max(0.5, vPad - 0.45);
    if (attempt >= 3) {
      fontSize = Math.max(5.5, fontSize - 0.5);
    }
    doc = buildSinglePageDoc(projects, options.monthLabel, fontSize, vPad);
  }

  const safeMonth = options.monthLabel.replace(/\s+/g, '_');
  doc.save(`Active_Projects_${safeMonth}.pdf`);
}

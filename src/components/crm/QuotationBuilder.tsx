'use client';

import { useEffect, useState, useMemo, useCallback } from 'react';
import { FiX, FiPlus, FiTrash2, FiPrinter, FiSave, FiChevronDown, FiChevronUp } from 'react-icons/fi';
import { useAuth } from '@/contexts/AuthContext';
import { useUserPermissions } from '@/hooks/useUserPermissions';
import { openQuotationPrint } from '@/lib/shareUtils';
import { calculateQuotationTotals } from '@/lib/quotationTotals';

// ─── Types ───────────────────────────────────────────────────────────────────

interface RateCardItem {
  id: string;
  section: string;
  item_name: string;
  unit: string;
  default_rate: number;
  is_lumpsum: boolean;
  sort_order: number;
}

interface QuotationItem {
  _key: string; // local key for React
  section: string;
  item_name: string;
  is_lumpsum: boolean;
  length_ft: string;
  width_ft: string;
  area_sqft: number;
  unit: string;
  rate: number;
  amount: number;
}

interface Lead {
  id: string;
  ref_no: string;
  client_name: string;
  phone: string;
  site_project: string;
  quote_value: number;
  approved_value?: number;
  status?: string;
  latest_quotation_id?: string;
  quote_version?: number;
}

interface Props {
  lead: Lead;
  onClose: () => void;
  onSaved: (newQuoteValue: number, quotation?: { id: string; version: number }) => void;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const fmt = (n: number) =>
  '₹' + Math.round(n).toLocaleString('en-IN');

function computeAmount(item: QuotationItem): number {
  if (item.is_lumpsum) return item.rate;
  return item.area_sqft * item.rate;
}

let _keyCounter = 0;
const newKey = () => `item_${++_keyCounter}_${Date.now()}`;

function sanitizeItems(items: QuotationItem[]): QuotationItem[] {
  const seenMap = new Map<string, QuotationItem>();
  
  items.forEach(item => {
    let name = item.item_name ? item.item_name.trim() : '';
    let section = item.section ? item.section.trim() : '';

    if (name.toLowerCase() === 'quartz top' || name.toLowerCase() === 'quartz') {
      name = 'Granite Top';
    }
    
    // Deduplicate by section and base item name (stripping LSM, parentheses, dashes, extra spaces)
    const baseSection = section.toLowerCase();
    const baseName = name
      .toLowerCase()
      .replace(/\s*\([^)]*\)/g, '')
      .replace(/[-—–]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const key = `${baseSection}::${baseName}`;

    const updatedItem = { ...item, section, item_name: name };
    if (!seenMap.has(key)) {
      seenMap.set(key, updatedItem);
    } else {
      const existing = seenMap.get(key)!;
      const updatedScore = (updatedItem.amount || 0) + (updatedItem.area_sqft || 0) + (updatedItem.rate || 0);
      const existingScore = (existing.amount || 0) + (existing.area_sqft || 0) + (existing.rate || 0);
      if (updatedScore > existingScore) {
        seenMap.set(key, updatedItem);
      }
    }
  });

  return Array.from(seenMap.values());
}

const DEFAULT_MATERIAL_SPECS: Record<string, string> = {
  'Plywood': '18mm BWP Ply — DT Platinum',
  'Outer Laminate': '1.0mm thick up to ₹1,600/sheet — Glossy or Matt finish',
  'Inner Laminate': '0.8mm Fabric Liner',
  'Edge Finish': '2mm thick PVC edge tape',
  'Hinges': 'Ebco',
  'Channels': 'Ebco',
  'Handles': 'SS finish — small up to ₹100, big up to ₹250',
  'Glass': 'Modi Guard / Saint Gobain',
  'Drawers': '2 per bedroom wardrobe — ₹3,000 extra per drawer',
  'Kitchen Ply': 'Royale Touche (lifetime warranty) for base; 710 Gurjan BWP elsewhere',
  'Kitchen Shutters': '1mm High Glossy Laminate; 0.8mm Fabric Liner inside',
  'Kitchen Accessories': 'Sleek brand tandem baskets',
  'False Ceiling Board': 'Saint Gobain Gyproc 12mm Gypsum',
  'FC Channels': 'Ultra channels 0.4 & 0.6mm',
  'Wiring': 'Finolex or equivalent grade, flexible piping',
};

// ─── Component ───────────────────────────────────────────────────────────────

export default function QuotationBuilder({ lead, onClose, onSaved }: Props) {
  const { user, isAdmin: authIsAdmin } = useAuth();
  const { hasPermission, isAdmin: permIsAdmin } = useUserPermissions();
  const isAdmin = Boolean(authIsAdmin || permIsAdmin || user?.role?.toLowerCase() === 'admin');
  const canEditApproved = Boolean(isAdmin || hasPermission('crm.edit_approved'));

  // Quotation is approved when the lead status is 'Approved'
  const isApproved = lead.status === 'Approved';
  // Approved quotes are locked for editing unless the user is Admin or has crm.edit_approved permission
  const isApprovedLocked = isApproved && !canEditApproved;

  const [tab, setTab] = useState<'sections' | 'items' | 'specs' | 'summary'>('sections');
  const [rateCard, setRateCard] = useState<RateCardItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [existingQuotation, setExistingQuotation] = useState<any>(null);

  const [customSections, setCustomSections] = useState<string[]>([]);

  // Selected sections (ordered list matters for display)
  const sectionsList = useMemo(() => {
    const seen = new Set<string>();
    rateCard.forEach(r => seen.add(r.section));
    customSections.forEach(s => seen.add(s));
    return Array.from(seen);
  }, [rateCard, customSections]);

  const [selectedSections, setSelectedSections] = useState<string[]>([]);
  const [draggedSectionIndex, setDraggedSectionIndex] = useState<number | null>(null);
  const [items, setItems] = useState<QuotationItem[]>([]);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});

  // Summary / discount / GST
  const [discountType, setDiscountType] = useState<'none' | 'percent' | 'flat'>('none');
  const [discountValue, setDiscountValue] = useState('');
  const [gstRate, setGstRate] = useState<number>(0);
  const [customGstValue, setCustomGstValue] = useState<string>('');
  const [waiveGst, setWaiveGst] = useState<boolean>(false);
  const [notes, setNotes] = useState('');
  const [materialSpecs, setMaterialSpecs] = useState<Record<string, string>>(DEFAULT_MATERIAL_SPECS);

  const [allQuotations, setAllQuotations] = useState<any[]>([]);
  const [selectedQuoteId, setSelectedQuoteId] = useState<string>('');

  // ── Load rate card + existing quotation ──────────────────────────────────
  useEffect(() => {
    async function load() {
      setLoading(true);
      const leadBranch = (lead as any)?.branch || 'Kukatpally';
      const [rcRes, qRes] = await Promise.all([
        fetch(`/api/rate-card?branch=${encodeURIComponent(leadBranch)}`, {
          headers: { 'x-branch': leadBranch }
        }),
        fetch(`/api/quotations?lead_id=${lead.id}`),
      ]);
      const rcData = await rcRes.json();
      const qData = await qRes.json();

      const standardRateCard: RateCardItem[] = rcData.data || [];
      setRateCard(standardRateCard);

      const quotations: any[] = qData.data || [];
      setAllQuotations(quotations);
      if (quotations.length > 0) {
        // Prefer the quotation that actually has items and amount > 0, matching approved or highest valid version
        const targetApprovedVal = Number(lead.approved_value) || Number(lead.quote_value) || 0;
        let latest = quotations.find((q: any) => {
          const itemsCount = q.quotation_items?.length || 0;
          return itemsCount > 0 && Math.abs(Number(q.final_amount) - targetApprovedVal) < 2;
        });
        if (!latest) {
          latest = quotations.find((q: any) => {
            const itemsCount = q.quotation_items?.length || 0;
            return itemsCount > 0 && Number(q.final_amount) > 0;
          });
        }
        if (!latest) {
          latest = quotations.find((q: any) => (q.quotation_items?.length || 0) > 0) || quotations[0];
        }

        setExistingQuotation(latest);
        setSelectedQuoteId(latest.id);
        setDiscountType(latest.discount_type || 'none');
        setDiscountValue(latest.discount_value ? String(latest.discount_value) : '');
        const loadedGst = latest.gst_rate != null ? Number(latest.gst_rate) : 0;
        if (loadedGst && ![0, 5, 12, 18, 28].includes(loadedGst)) {
          setGstRate(-1);
          setCustomGstValue(String(loadedGst));
        } else {
          setGstRate(loadedGst);
          setCustomGstValue('');
        }
        setNotes(latest.notes || '');
        const rawSpecs = latest.material_specs || DEFAULT_MATERIAL_SPECS;
        setWaiveGst(Boolean(rawSpecs?._waive_gst));
        const cleanSpecs = Object.fromEntries(
          Object.entries(rawSpecs).filter(([k]) => !k.startsWith('_'))
        ) as Record<string, string>;
        setMaterialSpecs(Object.keys(cleanSpecs).length > 0 ? cleanSpecs : DEFAULT_MATERIAL_SPECS);

        // Rebuild items from saved quotation (deduplicate and replace Quartz Top with Granite Top)
        const savedItems: QuotationItem[] = sanitizeItems(
          (latest.quotation_items || [])
            .sort((a: any, b: any) => a.sort_order - b.sort_order)
            .map((i: any) => ({
              _key: newKey(),
              section: i.section,
              item_name: i.item_name,
              is_lumpsum: i.is_lumpsum,
              length_ft: i.length_ft != null ? String(i.length_ft) : '',
              width_ft: i.width_ft != null ? String(i.width_ft) : '',
              area_sqft: i.area_sqft,
              unit: i.unit,
              rate: i.rate,
              amount: i.amount,
            }))
        );

        // Determine custom sections
        const savedSections = [...new Set(savedItems.map(i => i.section))];
        const standardSections = new Set(standardRateCard.map(r => r.section));
        const extraSections = savedSections.filter(s => !standardSections.has(s));
        setCustomSections(extraSections);

        const usedSections = [...new Set(savedItems.map(i => i.section))];
        setSelectedSections(usedSections);
        setItems(savedItems);
      }
      setLoading(false);
    }
    load();
  }, [lead.id]);

  const handleSwitchVersion = (id: string) => {
    const selected = allQuotations.find(q => q.id === id);
    if (!selected) return;
    setExistingQuotation(selected);
    setSelectedQuoteId(selected.id);
    setDiscountType(selected.discount_type || 'none');
    setDiscountValue(selected.discount_value ? String(selected.discount_value) : '');
    const loadedGst = selected.gst_rate != null ? Number(selected.gst_rate) : 0;
    if (loadedGst && ![0, 5, 12, 18, 28].includes(loadedGst)) {
      setGstRate(-1);
      setCustomGstValue(String(loadedGst));
    } else {
      setGstRate(loadedGst);
      setCustomGstValue('');
    }
    setNotes(selected.notes || '');
    const rawSpecs = selected.material_specs || DEFAULT_MATERIAL_SPECS;
    setWaiveGst(Boolean(rawSpecs?._waive_gst));
    const cleanSpecs = Object.fromEntries(
      Object.entries(rawSpecs).filter(([k]) => !k.startsWith('_'))
    ) as Record<string, string>;
    setMaterialSpecs(Object.keys(cleanSpecs).length > 0 ? cleanSpecs : DEFAULT_MATERIAL_SPECS);

    const savedItems: QuotationItem[] = sanitizeItems(
      (selected.quotation_items || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((i: any) => ({
          _key: newKey(),
          section: i.section,
          item_name: i.item_name,
          is_lumpsum: i.is_lumpsum,
          length_ft: i.length_ft != null ? String(i.length_ft) : '',
          width_ft: i.width_ft != null ? String(i.width_ft) : '',
          area_sqft: i.area_sqft,
          unit: i.unit,
          rate: i.rate,
          amount: i.amount,
        }))
    );

    // Determine custom sections
    const savedSections = [...new Set(savedItems.map(i => i.section))];
    const standardSections = new Set(rateCard.map(r => r.section));
    const extraSections = savedSections.filter(s => !standardSections.has(s));
    setCustomSections(extraSections);

    const usedSections = [...new Set(savedItems.map(i => i.section))];
    setSelectedSections(usedSections);
    setItems(savedItems);
  };

  // ── Toggle section ────────────────────────────────────────────────────────
  const toggleSection = useCallback((section: string) => {
    setSelectedSections(prev => {
      if (prev.includes(section)) {
        // Remove section and its items
        setItems(cur => cur.filter(i => i.section !== section));
        return prev.filter(s => s !== section);
      } else {
        // Add section with default items from rate card (sanitized & deduplicated)
        const defaults = rateCard
          .filter(r => r.section === section)
          .map(r => ({
            _key: newKey(),
            section: r.section,
            item_name: r.item_name.trim().toLowerCase() === 'quartz top' ? 'Granite Top' : r.item_name,
            is_lumpsum: r.is_lumpsum,
            length_ft: '',
            width_ft: '',
            area_sqft: r.is_lumpsum ? 1 : 0,
            unit: r.unit,
            rate: r.default_rate,
            amount: r.is_lumpsum ? r.default_rate : 0,
          }));
        setItems(cur => sanitizeItems([...cur, ...defaults]));
        return [...prev, section];
      }
    });
  }, [rateCard]);

  // ── Drag & Drop reorder section ───────────────────────────────────────────
  const handleDragStartSection = useCallback((e: React.DragEvent, index: number) => {
    setDraggedSectionIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    if (e.dataTransfer.setData) {
      e.dataTransfer.setData('text/plain', String(index));
    }
  }, []);

  const handleDropSection = useCallback((targetIndex: number) => {
    if (draggedSectionIndex === null || draggedSectionIndex === targetIndex) return;
    setSelectedSections(prev => {
      const next = [...prev];
      const [movedItem] = next.splice(draggedSectionIndex, 1);
      next.splice(targetIndex, 0, movedItem);
      return next;
    });
    setDraggedSectionIndex(null);
  }, [draggedSectionIndex]);

  // ── Item mutations ────────────────────────────────────────────────────────
  const updateItem = useCallback((key: string, patch: Partial<QuotationItem>) => {
    setItems(cur => cur.map(item => {
      if (item._key !== key) return item;
      const updated = { ...item, ...patch };
      // Recompute area and amount
      if (!updated.is_lumpsum) {
        const l = parseFloat(updated.length_ft) || 0;
        const w = parseFloat(updated.width_ft) || 0;
        updated.area_sqft = parseFloat((l * w).toFixed(2));
      } else {
        updated.area_sqft = 1;
      }
      updated.amount = computeAmount(updated);
      return updated;
    }));
  }, []);

  const removeItem = useCallback((key: string) => {
    setItems(cur => cur.filter(i => i._key !== key));
  }, []);

  const addCustomItem = useCallback((section: string) => {
    setItems(cur => [...cur, {
      _key: newKey(),
      section,
      item_name: '',
      is_lumpsum: false,
      length_ft: '',
      width_ft: '',
      area_sqft: 0,
      unit: 'sqft',
      rate: 0,
      amount: 0,
    }]);
  }, []);

  // ── Computed totals ───────────────────────────────────────────────────────
  const subtotal = useMemo(() => items.reduce((s, i) => s + i.amount, 0), [items]);

  const effectiveGstRate = useMemo(() => {
    if (gstRate === -1) return parseFloat(customGstValue) || 0;
    return gstRate;
  }, [gstRate, customGstValue]);

  const {
    gstAmount,
    subtotalWithGst,
    baseDiscountAmount,
    waivedGstAmount,
    discountAmount,
    finalAmount,
  } = useMemo(
    () => calculateQuotationTotals(subtotal, discountType, discountValue, effectiveGstRate, waiveGst),
    [subtotal, discountType, discountValue, effectiveGstRate, waiveGst]
  );

  const sectionTotals = useMemo(() => {
    const map: Record<string, number> = {};
    items.forEach(i => { map[i.section] = (map[i.section] || 0) + i.amount; });
    return map;
  }, [items]);

  // ── Save ──────────────────────────────────────────────────────────────────
  const handleSave = async (asNewVersion = false) => {
    if (isApprovedLocked) {
      alert('This quotation is approved. Only administrators or users with "crm.edit_approved" permission can modify approved quotations.');
      return;
    }
    if (items.length === 0) return alert('Add at least one item.');
    if (finalAmount <= 0) {
      alert('Cannot save quotation: Total quotation amount must be greater than ₹0. Please ensure items, dimensions, and rates are specified.');
      return;
    }
    setSaving(true);
    try {
      // Order items matching custom room section sequence
      const orderedItems = selectedSections.flatMap(sec => items.filter(i => i.section === sec));
      const orphanItems = items.filter(i => !selectedSections.includes(i.section));
      const finalOrderedItems = [...orderedItems, ...orphanItems];

      const isUpdate = existingQuotation && !asNewVersion;
      const method = isUpdate ? 'PUT' : 'POST';

      const payload: any = {
        lead_id: lead.id,
        items: finalOrderedItems.map(({ _key, ...rest }) => rest),
        discount_type: discountType,
        discount_value: parseFloat(discountValue) || 0,
        gst_rate: effectiveGstRate,
        gst_amount: gstAmount,
        waive_gst: waiveGst,
        notes,
        material_specs: {
          ...materialSpecs,
          ...(waiveGst ? { _waive_gst: true } : {}),
        },
      };

      if (isUpdate) {
        payload.id = existingQuotation.id;
      }

      const res = await fetch('/api/quotations', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');

      if (data.data) {
        setExistingQuotation(data.data);
      }

      onSaved(finalAmount, data.data ? { id: data.data.id, version: data.data.version || 1 } : undefined);
      // Open print safely on mobile and desktop
      openQuotationPrint(`/quotations/${data.data.id}/print`);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setSaving(false);
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div style={styles.overlay}>
        <div style={styles.modal}>
          <div style={styles.loadingCenter}>Loading rate card…</div>
        </div>
      </div>
    );
  }

  return (
    <div className="qb-overlay" style={styles.overlay} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <style>{`
        @keyframes slideUpSheet {
          from { transform: translateY(100%); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
        @media (max-width: 640px) {
          .qb-overlay {
            padding: 0 !important;
            align-items: flex-end !important;
          }
          .qb-modal {
            max-height: 92dvh !important;
            height: auto !important;
            border-radius: 24px 24px 0 0 !important;
            max-width: 100% !important;
            margin: 0 !important;
            animation: slideUpSheet 0.35s cubic-bezier(0.16, 1, 0.3, 1) forwards !important;
            display: flex !important;
            flex-direction: column !important;
          }
          .qb-header {
            padding: 10px 14px !important;
          }
          .qb-tabs {
            flex-wrap: wrap !important;
          }
          .qb-tab {
            padding: 8px 12px !important;
            font-size: 11px !important;
            flex: 1 !important;
            justify-content: center !important;
          }
          .qb-tab-badge {
            display: none !important;
          }
          .qb-body {
            padding: 10px !important;
          }
          .qb-section-grid {
            grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)) !important;
            gap: 8px !important;
          }
          .qb-desktop-headers {
            display: none !important;
          }
          .qb-item-row {
            flex-direction: column !important;
            align-items: stretch !important;
            padding: 10px 8px !important;
            gap: 8px !important;
          }
          .qb-row-inputs {
            display: grid !important;
            grid-template-columns: 1fr 1fr 1fr 1.5fr 1.5fr auto !important;
            gap: 6px !important;
            align-items: center !important;
          }
          .qb-cell {
            width: auto !important;
          }
          .qb-label-hint {
            display: block !important;
            font-size: 9px;
            color: #999;
            margin-bottom: 2px;
            font-weight: bold;
          }
          .qb-footer {
            flex-direction: column !important;
            gap: 10px !important;
            align-items: stretch !important;
            text-align: center !important;
            padding: 12px 14px !important;
          }
          .qb-footer-actions {
            display: flex !important;
            flex-direction: column !important;
            gap: 8px !important;
          }
          .qb-footer-actions button {
            width: 100% !important;
            justify-content: center !important;
            padding: 12px 10px !important;
          }
          .qb-spec-row {
            flex-direction: column !important;
            align-items: stretch !important;
            gap: 4px !important;
          }
          .qb-spec-label {
            width: 100% !important;
            margin-bottom: 2px !important;
          }
        }
      `}</style>
      <div className="qb-modal" style={styles.modal}>
        {/* Header */}
        <div className="qb-header" style={styles.header}>
          <div>
            <div style={styles.headerTitle}>Quotation Builder</div>
            <div style={{ ...styles.headerSub, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '2px' }}>
              <span>{lead.client_name} · {lead.ref_no}</span>
              {allQuotations.length > 0 && (
                <select
                  value={selectedQuoteId}
                  onChange={(e) => handleSwitchVersion(e.target.value)}
                  style={{
                    background: '#3a3a3a',
                    color: '#fff',
                    border: '1px solid #555',
                    borderRadius: '4px',
                    padding: '2px 6px',
                    fontSize: '11px',
                    outline: 'none',
                    cursor: 'pointer',
                    fontWeight: 600
                  }}
                >
                  {allQuotations.map((q) => {
                    const count = q.quotation_items?.length || 0;
                    const amt = Number(q.final_amount) || 0;
                    const label = count === 0
                      ? `v${q.version} (Empty / ₹0)`
                      : `v${q.version} (${count} items • ₹${amt.toLocaleString('en-IN')})`;
                    return (
                      <option key={q.id} value={q.id}>
                        {label}
                      </option>
                    );
                  })}
                </select>
              )}
              {isApproved && (
                <span style={{
                  background: isApprovedLocked ? '#78350f' : '#1e3a8a',
                  color: isApprovedLocked ? '#fef3c7' : '#bfdbfe',
                  padding: '2px 8px',
                  borderRadius: '12px',
                  fontSize: '10px',
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px'
                }}>
                  {isApprovedLocked ? '🔒 Approved (Locked)' : '✓ Approved'}
                </span>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button onClick={onClose} style={styles.closeBtn}><FiX size={20} /></button>
          </div>
        </div>

        {/* Tabs */}
        <div className="qb-tabs" style={styles.tabs}>
          {(['sections', 'items', 'specs', 'summary'] as const).map(t => (
            <button key={t} className="qb-tab" onClick={() => setTab(t)} style={{ ...styles.tab, ...(tab === t ? styles.tabActive : {}) }}>
              {t === 'specs' ? 'Specs' : t.charAt(0).toUpperCase() + t.slice(1)}
              {t === 'items' && items.length > 0 && <span className="qb-tab-badge" style={styles.tabBadge}>{items.length}</span>}
              {t === 'summary' && subtotal > 0 && <span className="qb-tab-badge" style={styles.tabBadge}>{fmt(finalAmount)}</span>}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="qb-body" style={styles.body}>

          {/* ── SECTIONS TAB ── */}
          {tab === 'sections' && (
            <div className="qb-section-grid" style={styles.sectionGrid}>
              {sectionsList.map(section => {
                const selected = selectedSections.includes(section);
                return (
                  <button
                    key={section}
                    onClick={() => {
                      if (isApprovedLocked) {
                        alert('This quotation is approved. Only administrators can modify room sections.');
                        return;
                      }
                      toggleSection(section);
                    }}
                    style={{ ...styles.sectionCard, ...(selected ? styles.sectionCardActive : {}) }}
                  >
                    <span style={styles.sectionCheck}>{selected ? '✓' : '+'}</span>
                    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, gap: '2px' }}>
                      <span style={styles.sectionLabel}>{section}</span>
                      {selected && sectionTotals[section] > 0 && (
                        <span style={styles.sectionTotal}>{fmt(sectionTotals[section])}</span>
                      )}
                    </div>
                  </button>
                );
              })}
              {!isApprovedLocked && (
                <button
                  onClick={() => {
                    const name = prompt('Enter custom section name (e.g. Balcony, Home Theatre, Bar Area):');
                    if (name && name.trim()) {
                      const trimmed = name.trim();
                      if (sectionsList.includes(trimmed)) {
                        return alert('Section already exists.');
                      }
                      setCustomSections(prev => [...prev, trimmed]);
                      setSelectedSections(prev => [...prev, trimmed]);
                    }
                  }}
                  style={{
                    ...styles.sectionCard,
                    border: '2px dashed #dcdcdc',
                    background: '#fafafa',
                    color: '#666',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <span style={{ fontSize: '18px', fontWeight: 'bold' }}>+</span>
                  <span style={{ fontSize: '12px', fontWeight: 600 }}>Add Custom Section</span>
                </button>
              )}
            </div>
          )}

          {/* ── SPECS TAB ── */}
          {tab === 'specs' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '55vh', overflowY: 'auto', paddingRight: '6px' }}>
              <div style={{ fontSize: '12px', color: '#666', marginBottom: '6px', fontStyle: 'italic', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Modify the material and hardware specifications for this quotation:</span>
                {!isApprovedLocked && (
                  <button
                    onClick={() => {
                      const label = prompt('Enter custom specification name (e.g., Plumbing, Paint Brand, Lighting):');
                      if (label && label.trim()) {
                        const trimmed = label.trim();
                        if (materialSpecs[trimmed] !== undefined) {
                          return alert('Specification already exists.');
                        }
                        setMaterialSpecs(prev => ({ ...prev, [trimmed]: '' }));
                      }
                    }}
                    style={{
                      background: '#f5c518',
                      color: '#2b2b2b',
                      border: 'none',
                      borderRadius: '4px',
                      padding: '4px 10px',
                      fontSize: '11px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    <FiPlus size={10} /> Add Spec Row
                  </button>
                )}
              </div>
              {Object.entries(materialSpecs).map(([label, value]) => (
                <div key={label} style={{ display: 'flex', alignItems: 'center', gap: '12px', borderBottom: '1px solid #f5f5f5', paddingBottom: '8px' }}>
                  <span style={{ width: '140px', fontSize: '12px', fontWeight: 600, color: '#333', flexShrink: 0 }}>{label}</span>
                  <input
                    style={{
                      flex: 1,
                      border: '1px solid #ddd',
                      borderRadius: '4px',
                      padding: '5px 8px',
                      fontSize: '12px',
                      color: isApprovedLocked ? '#555' : '#444',
                      background: isApprovedLocked ? '#f5f5f5' : '#fff',
                      outline: 'none',
                    }}
                    readOnly={isApprovedLocked}
                    value={value}
                    onChange={(e) => setMaterialSpecs(prev => ({ ...prev, [label]: e.target.value }))}
                  />
                  {!isApprovedLocked && (
                    <button
                      onClick={() => {
                        if (confirm(`Remove "${label}" from specifications?`)) {
                          setMaterialSpecs(prev => {
                            const copy = { ...prev };
                            delete copy[label];
                            return copy;
                          });
                        }
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: '#ef4444',
                        cursor: 'pointer',
                        padding: '4px',
                        display: 'flex',
                        alignItems: 'center'
                      }}
                      title="Delete specification row"
                    >
                      <FiTrash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* ── ITEMS TAB ── */}
          {tab === 'items' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px', gap: '8px', flexWrap: 'wrap' }}>
                {!isApprovedLocked && (
                  <button
                    onClick={() => {
                      const name = prompt('Enter new Room / Section name (e.g. Balcony, Home Theatre, Servant Room):');
                      if (name && name.trim()) {
                        const trimmed = name.trim();
                        if (selectedSections.includes(trimmed)) {
                          return alert('This room section is already added.');
                        }
                        setCustomSections(prev => [...prev, trimmed]);
                        setSelectedSections(prev => [...prev, trimmed]);
                      }
                    }}
                    style={{
                      background: '#f5c518',
                      color: '#2b2b2b',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '6px 14px',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                  >
                    <FiPlus size={14} /> Add Another Room / Section
                  </button>
                )}
                <button
                  onClick={() => setTab('sections')}
                  style={{
                    background: 'none',
                    border: '1px solid #ddd',
                    color: '#666',
                    borderRadius: '6px',
                    padding: '5px 10px',
                    fontSize: '11px',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  Manage All Rooms ({selectedSections.length})
                </button>
              </div>

              {selectedSections.length === 0 && (
                <div style={styles.emptyHint}>← Select or add room sections first</div>
              )}
              {selectedSections.map((section, secIdx) => {
                const sectionItems = items.filter(i => i.section === section);
                const collapsed = collapsedSections[section];
                const isDragging = draggedSectionIndex === secIdx;
                return (
                  <div 
                    key={section} 
                    draggable={true}
                    onDragStart={(e) => handleDragStartSection(e, secIdx)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }}
                    onDrop={() => handleDropSection(secIdx)}
                    style={{
                      ...styles.sectionBlock,
                      opacity: isDragging ? 0.4 : 1,
                      border: isDragging ? '2px dashed #f5c518' : undefined,
                      transition: 'opacity 0.2s'
                    }}
                  >
                    <div style={styles.sectionHeader}>
                      {/* Drag Grip Handle */}
                      <span
                        title="Drag to reorder room section"
                        style={{
                          cursor: 'grab',
                          color: '#f5c518',
                          fontSize: '16px',
                          fontWeight: 'bold',
                          paddingRight: '8px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          userSelect: 'none'
                        }}
                      >
                        ⠿
                      </span>

                      <div 
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, cursor: 'pointer' }}
                        onClick={() => setCollapsedSections(p => ({ ...p, [section]: !p[section] }))}
                      >
                        <span style={styles.sectionHeaderName}>{section}</span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span style={styles.sectionHeaderTotal}>{fmt(sectionTotals[section] || 0)}</span>

                        <div 
                          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                          onClick={() => setCollapsedSections(p => ({ ...p, [section]: !p[section] }))}
                        >
                          {collapsed ? <FiChevronDown size={14} /> : <FiChevronUp size={14} />}
                        </div>
                      </div>
                    </div>
                    {!collapsed && (
                      <>
                        {/* Column headers */}
                        <div className="qb-desktop-headers" style={styles.itemRow}>
                          <div style={{ ...styles.col, ...styles.colDesc, fontWeight: 600, fontSize: '11px', color: '#888' }}>Description</div>
                          <div style={{ ...styles.col, ...styles.colLW, justifyContent: 'center', fontWeight: 600, fontSize: '11px', color: '#888' }}>L (ft)</div>
                          <div style={{ ...styles.col, ...styles.colLW, justifyContent: 'center', fontWeight: 600, fontSize: '11px', color: '#888' }}>W (ft)</div>
                          <div style={{ ...styles.col, ...styles.colArea, justifyContent: 'center', fontWeight: 600, fontSize: '11px', color: '#888' }}>Area</div>
                          <div style={{ ...styles.col, ...styles.colRate, justifyContent: 'flex-end', fontWeight: 600, fontSize: '11px', color: '#888' }}>Rate ₹</div>
                          <div style={{ ...styles.col, ...styles.colAmt, justifyContent: 'flex-end', fontWeight: 600, fontSize: '11px', color: '#888' }}>Amount ₹</div>
                          <div style={{ width: '28px' }} />
                        </div>

                        {sectionItems.map((item, idx) => (
                          <div key={item._key} className="qb-item-row" style={{ ...styles.itemRow, background: idx % 2 === 0 ? '#fff' : '#fafaf7' }}>
                            {/* Description */}
                            <div className="qb-cell qb-desc-col" style={{ ...styles.col, ...styles.colDesc }}>
                              <input
                                style={{ ...styles.input, ...(isApprovedLocked ? { background: '#f5f5f5', color: '#555', cursor: 'default' } : {}) }}
                                value={item.item_name}
                                placeholder="Item name"
                                readOnly={isApprovedLocked}
                                onChange={e => updateItem(item._key, { item_name: e.target.value })}
                              />
                            </div>
                            {/* L */}
                            <div className="qb-cell" style={{ ...styles.col, ...styles.colLW, flexDirection: 'column', alignItems: 'stretch' }}>
                              <span className="qb-label-hint" style={{ display: 'none' }}>L (ft)</span>
                              {item.is_lumpsum
                                ? <span style={styles.dash}>—</span>
                                : <input style={{ ...styles.input, textAlign: 'center', ...(isApprovedLocked ? { background: '#f5f5f5', color: '#555', cursor: 'default' } : {}) }} value={item.length_ft} placeholder="0" readOnly={isApprovedLocked} onChange={e => updateItem(item._key, { length_ft: e.target.value })} />
                              }
                            </div>
                            {/* W */}
                            <div className="qb-cell" style={{ ...styles.col, ...styles.colLW, flexDirection: 'column', alignItems: 'stretch' }}>
                              <span className="qb-label-hint" style={{ display: 'none' }}>W (ft)</span>
                              {item.is_lumpsum
                                ? <span style={styles.dash}>—</span>
                                : <input style={{ ...styles.input, textAlign: 'center', ...(isApprovedLocked ? { background: '#f5f5f5', color: '#555', cursor: 'default' } : {}) }} value={item.width_ft} placeholder="0" readOnly={isApprovedLocked} onChange={e => updateItem(item._key, { width_ft: e.target.value })} />
                              }
                            </div>
                            {/* Area */}
                            <div className="qb-cell" style={{ ...styles.col, ...styles.colArea, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                              <span className="qb-label-hint" style={{ display: 'none' }}>Area</span>
                              <div style={{ fontSize: '12px', color: item.is_lumpsum ? '#aaa' : '#333', textAlign: 'center', padding: '4px 0' }}>
                                {item.is_lumpsum ? <span style={styles.lsmTag}>LSM</span> : item.area_sqft}
                              </div>
                            </div>
                            {/* Rate */}
                            <div className="qb-cell" style={{ ...styles.col, ...styles.colRate, flexDirection: 'column', alignItems: 'stretch' }}>
                              <span className="qb-label-hint" style={{ display: 'none' }}>Rate (₹)</span>
                              <input
                                style={{ ...styles.input, textAlign: 'right', ...(isApprovedLocked ? { background: '#f5f5f5', color: '#555', cursor: 'default' } : {}) }}
                                value={item.rate}
                                type="number"
                                readOnly={isApprovedLocked}
                                onChange={e => updateItem(item._key, { rate: parseFloat(e.target.value) || 0 })}
                              />
                            </div>
                            {/* Amount */}
                            <div className="qb-cell" style={{ ...styles.col, ...styles.colAmt, flexDirection: 'column', alignItems: 'stretch' }}>
                              <span className="qb-label-hint" style={{ display: 'none' }}>Amount (₹)</span>
                              <div style={{ textAlign: 'right', fontSize: '12px', fontWeight: 600, color: '#2b2b2b', padding: '4px 0' }}>
                                {fmt(item.amount)}
                              </div>
                            </div>
                            {/* Delete */}
                            <div className="qb-cell" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '28px' }}>
                              <span className="qb-label-hint" style={{ display: 'none' }}>&nbsp;</span>
                              {!isApprovedLocked && (
                                <button onClick={() => removeItem(item._key)} style={styles.deleteBtn} title="Remove">
                                  <FiTrash2 size={13} />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}

                        {/* Add custom item */}
                        {!isApprovedLocked && (
                          <button onClick={() => addCustomItem(section)} style={styles.addItemBtn}>
                            <FiPlus size={12} /> Add item
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* ── SUMMARY TAB ── */}
          {tab === 'summary' && (
            <div>
              {/* Section breakdown */}
              <table style={styles.summaryTable}>
                <tbody>
                  {selectedSections.map(section => (
                    <tr key={section}>
                      <td style={styles.summaryLabel}>{section}</td>
                      <td style={styles.summaryValue}>{fmt(sectionTotals[section] || 0)}</td>
                    </tr>
                  ))}
                  <tr style={styles.summaryDivider}>
                    <td colSpan={2} />
                  </tr>
                  <tr>
                    <td style={{ ...styles.summaryLabel, fontWeight: 700, fontSize: '14px' }}>Subtotal (Ex. GST)</td>
                    <td style={{ ...styles.summaryValue, fontWeight: 700, fontSize: '14px' }}>{fmt(subtotal)}</td>
                  </tr>
                </tbody>
              </table>

              {/* GST Tax Configuration & Discount (Side-by-Side) */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px', marginBottom: '16px' }}>
                {/* GST Tax Configuration */}
                <div style={{ ...styles.discountBlock, marginBottom: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <div style={styles.discountTitle}>GST Tax Option</div>
                    {effectiveGstRate > 0 && (
                      <span style={{ fontSize: '11px', fontWeight: 600, color: '#16a34a' }}>
                        {effectiveGstRate === 18 ? '9% CGST + 9% SGST' : `${effectiveGstRate}% GST`}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
                    {[
                      { label: 'None (0%)', val: 0 },
                      { label: '5%', val: 5 },
                      { label: '12%', val: 12 },
                      { label: '18% (Standard)', val: 18 },
                      { label: '28%', val: 28 },
                      { label: 'Custom', val: -1 },
                    ].map(opt => {
                      const isSelected = gstRate === opt.val;
                      return (
                        <button
                          key={opt.label}
                          type="button"
                          disabled={isApprovedLocked}
                          onClick={() => {
                            if (isApprovedLocked) return;
                            setGstRate(opt.val);
                            if (opt.val !== -1) setCustomGstValue('');
                          }}
                          style={{
                            padding: '5px 10px',
                            borderRadius: '6px',
                            border: isSelected ? '2px solid #f5c518' : '1px solid #e2e8f0',
                            background: isSelected ? '#fffbeb' : '#f8fafc',
                            color: isSelected ? '#92400e' : '#475569',
                            fontWeight: isSelected ? 700 : 500,
                            fontSize: '12px',
                            cursor: isApprovedLocked ? 'default' : 'pointer',
                            opacity: isApprovedLocked && !isSelected ? 0.6 : 1,
                            transition: 'all 0.15s ease',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  {gstRate === -1 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
                      <input
                        style={{ ...styles.discountInput, width: '120px', ...(isApprovedLocked ? { background: '#f5f5f5' } : {}) }}
                        type="number"
                        placeholder="Custom %"
                        value={customGstValue}
                        readOnly={isApprovedLocked}
                        onChange={e => setCustomGstValue(e.target.value)}
                      />
                      <span style={{ fontSize: '12px', color: '#64748b' }}>% GST</span>
                    </div>
                  )}
                  {effectiveGstRate > 0 && gstAmount > 0 && (
                    <div style={{ marginTop: '8px', fontSize: '12px', color: '#16a34a', fontWeight: 600, display: 'flex', justifyContent: 'space-between' }}>
                      <span>GST ({effectiveGstRate}%):</span>
                      <span>+ {fmt(gstAmount)}</span>
                    </div>
                  )}
                </div>

                {/* Discount */}
                <div style={{ ...styles.discountBlock, marginBottom: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <div style={{ ...styles.discountTitle, marginBottom: 0 }}>Discount (on Subtotal + GST)</div>
                    {discountAmount > 0 && (
                      <span style={styles.discountAmt}>− {fmt(discountAmount)}</span>
                    )}
                  </div>
                  <div style={styles.discountRow}>
                    <select
                      style={{ ...styles.discountSelect, ...(isApprovedLocked ? { background: '#f5f5f5', cursor: 'default' } : {}) }}
                      value={discountType}
                      disabled={isApprovedLocked}
                      onChange={e => setDiscountType(e.target.value as any)}
                    >
                      <option value="none">No discount</option>
                      <option value="percent">Percentage (%)</option>
                      <option value="flat">Flat amount (₹)</option>
                    </select>
                    {discountType !== 'none' && (
                      <input
                        style={{ ...styles.discountInput, ...(isApprovedLocked ? { background: '#f5f5f5', cursor: 'default' } : {}) }}
                        type="number"
                        placeholder={discountType === 'percent' ? 'e.g. 5' : 'e.g. 20000'}
                        value={discountValue}
                        readOnly={isApprovedLocked}
                        onChange={e => setDiscountValue(e.target.value)}
                      />
                    )}
                  </div>
                  {effectiveGstRate > 0 && gstAmount > 0 && (
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        marginTop: '10px',
                        padding: '6px 8px',
                        borderRadius: '6px',
                        background: waiveGst ? '#fef2f2' : '#ffffff',
                        border: waiveGst ? '1px solid #fecaca' : '1px solid #e2e8f0',
                        fontSize: '12px',
                        color: waiveGst ? '#b91c1c' : '#475569',
                        fontWeight: waiveGst ? 600 : 500,
                        cursor: isApprovedLocked ? 'default' : 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={waiveGst}
                        disabled={isApprovedLocked}
                        onChange={e => setWaiveGst(e.target.checked)}
                      />
                      <span>Remove GST &amp; show as discount (+ {fmt(gstAmount)})</span>
                    </label>
                  )}
                  {waiveGst && waivedGstAmount > 0 && baseDiscountAmount > 0 && (
                    <div style={{ marginTop: '6px', fontSize: '11px', color: '#64748b' }}>
                      Base Discount: {fmt(baseDiscountAmount)} + GST Waived: {fmt(waivedGstAmount)}
                    </div>
                  )}
                </div>
              </div>

              {/* Final Breakdown */}
              <div style={styles.finalBlock}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' }}>
                  {effectiveGstRate > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#16a34a' }}>
                      <span>GST ({effectiveGstRate}% on Subtotal):</span>
                      <span>+ {fmt(gstAmount)}</span>
                    </div>
                  )}
                  {effectiveGstRate > 0 && discountAmount > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#aaa' }}>
                      <span>Total (Incl. GST):</span>
                      <span>{fmt(subtotalWithGst)}</span>
                    </div>
                  )}
                  {discountAmount > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#f87171' }}>
                      <span>Discount{waiveGst && waivedGstAmount > 0 ? ' (Incl. GST Waived)' : ''}:</span>
                      <span>− {fmt(discountAmount)}</span>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px', paddingTop: (discountAmount > 0 || effectiveGstRate > 0) ? '6px' : '0', borderTop: (discountAmount > 0 || effectiveGstRate > 0) ? '1px solid rgba(255,255,255,0.15)' : 'none' }}>
                    <span style={styles.finalLabel}>
                      Grand Total {effectiveGstRate > 0 && !waiveGst ? `(Incl. ${effectiveGstRate}% GST)` : '(Net Payable)'}
                    </span>
                    <span style={styles.finalAmount}>{fmt(finalAmount)}</span>
                  </div>
                </div>
              </div>

              {/* Payment schedule preview */}
              <div style={styles.paymentBlock}>
                <div style={styles.paymentTitle}>Payment Schedule</div>
                {[
                  { stage: 'Stage 1', label: 'Token Advance', pct: 10 },
                  { stage: 'Stage 2', label: 'Before Start of Work', pct: 40 },
                  { stage: 'Stage 3', label: 'Completion of Boxes & Inside Laminate', pct: 30 },
                  { stage: 'Stage 4', label: 'Completion of Outside Laminate', pct: 15 },
                  { stage: 'Stage 5', label: 'At Handover', pct: 5 },
                ].map(({ stage, label, pct }) => (
                  <div key={stage} style={styles.paymentRow}>
                    <span style={styles.paymentStage}>{stage}</span>
                    <span style={styles.paymentLabel}>{label}</span>
                    <span style={styles.paymentPct}>{pct}%</span>
                    <span style={styles.paymentAmt}>{fmt((finalAmount * pct) / 100)}</span>
                  </div>
                ))}
              </div>

              {/* Notes */}
              <div style={{ marginTop: '16px' }}>
                <label style={styles.notesLabel}>Notes (internal)</label>
                <textarea
                  style={{ ...styles.notesArea, ...(isApprovedLocked ? { background: '#f5f5f5', color: '#555' } : {}) }}
                  rows={3}
                  value={notes}
                  readOnly={isApprovedLocked}
                  placeholder="Any notes for this quotation…"
                  onChange={e => setNotes(e.target.value)}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="qb-footer" style={styles.footer}>
          <div style={{ fontSize: '12px', color: '#888' }}>
            {items.length} items · {fmt(subtotal)}
            {discountAmount > 0 && ` − ${fmt(discountAmount)} disc`}
            {effectiveGstRate > 0 && ` + ${fmt(gstAmount)} GST`}
            {` = ${fmt(finalAmount)}`}
          </div>
          <div className="qb-footer-actions" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            {existingQuotation && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <button
                  type="button"
                  style={styles.printBtn}
                  onClick={() => openQuotationPrint(`/quotations/${existingQuotation.id}/print`)}
                  title="Print full quotation with prices for client"
                >
                  <FiPrinter size={14} /> Client PDF (v{existingQuotation.version})
                </button>
                <button
                  type="button"
                  style={{
                    ...styles.printBtn,
                    background: '#4c1d95',
                    borderColor: '#7c3aed',
                    color: '#e9d5ff'
                  }}
                  onClick={() => openQuotationPrint(`/quotations/${existingQuotation.id}/print?designer=1`)}
                  title="Print scope of work for designer (rates & amounts hidden)"
                >
                  🎨 Designer Copy (No Prices)
                </button>
              </div>
            )}

            {isApprovedLocked ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '12px', color: '#f59e0b', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}>
                  🔒 Approved (Read-Only)
                </span>
                <button
                  type="button"
                  style={{ ...styles.saveBtn, background: '#4b5563', color: '#fff', cursor: 'pointer' }}
                  onClick={onClose}
                >
                  Close
                </button>
              </div>
            ) : existingQuotation ? (
              <>
                <button
                  type="button"
                  style={{ ...styles.saveBtn, opacity: saving ? 0.7 : 1 }}
                  onClick={() => handleSave(false)}
                  disabled={saving}
                  title="Save edits directly to current quotation version"
                >
                  <FiSave size={14} /> {saving ? 'Saving…' : `Update v${existingQuotation.version}`}
                </button>
                <button
                  type="button"
                  style={{ ...styles.saveBtn, background: '#374151', color: '#fff', opacity: saving ? 0.7 : 1 }}
                  onClick={() => handleSave(true)}
                  disabled={saving}
                  title="Create a new version (v+1)"
                >
                  <FiPlus size={14} /> {saving ? 'Saving…' : `New Version (v${(existingQuotation.version || 1) + 1})`}
                </button>
              </>
            ) : (
              <button
                type="button"
                style={{ ...styles.saveBtn, opacity: saving ? 0.7 : 1 }}
                onClick={() => handleSave(false)}
                disabled={saving}
              >
                <FiSave size={14} /> {saving ? 'Saving…' : 'Save & Print'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Inline styles (matches app dark/gold theme) ─────────────────────────────

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 1000, padding: '16px',
  },
  modal: {
    background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '900px',
    maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
    boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
  },
  header: {
    background: '#2b2b2b', padding: '14px 18px',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  },
  headerTitle: { color: '#f5c518', fontWeight: 700, fontSize: '16px' },
  headerSub: { color: '#bbb', fontSize: '12px', marginTop: '2px' },
  versionBadge: {
    marginLeft: '8px', background: '#f5c518', color: '#2b2b2b',
    borderRadius: '4px', padding: '1px 6px', fontSize: '10px', fontWeight: 700,
  },
  closeBtn: {
    background: 'none', border: 'none', color: '#ccc', cursor: 'pointer',
    display: 'flex', alignItems: 'center', padding: '4px',
  },
  tabs: { display: 'flex', borderBottom: '2px solid #f0f0f0', background: '#fafafa' },
  tab: {
    padding: '10px 20px', borderBottom: '2px solid transparent', background: 'none', cursor: 'pointer',
    fontSize: '13px', color: '#666', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '6px',
  },
  tabActive: { color: '#2b2b2b', fontWeight: 700, borderBottom: '2px solid #f5c518', marginBottom: '-2px' },
  tabBadge: {
    background: '#f5c518', color: '#2b2b2b', borderRadius: '10px',
    padding: '1px 6px', fontSize: '10px', fontWeight: 700,
  },
  body: { flex: 1, overflowY: 'auto', padding: '16px' },
  loadingCenter: { textAlign: 'center', padding: '40px', color: '#888' },

  // Sections grid
  sectionGrid: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: '10px',
  },
  sectionCard: {
    border: '1.5px solid #e0e0e0', borderRadius: '8px', padding: '12px 10px',
    background: '#fff', cursor: 'pointer', textAlign: 'left', display: 'flex',
    flexDirection: 'row', alignItems: 'center', gap: '10px', transition: 'all 0.15s',
  },
  sectionCardActive: {
    border: '1.5px solid #f5c518', background: '#fffbea',
  },
  sectionCheck: { fontSize: '16px', fontWeight: 700, color: '#f5c518' },
  sectionLabel: { fontSize: '13px', fontWeight: 600, color: '#2b2b2b' },
  sectionTotal: { fontSize: '11px', color: '#888' },
  emptyHint: { color: '#aaa', textAlign: 'center', padding: '40px', fontSize: '14px' },

  // Items table
  sectionBlock: { marginBottom: '16px', border: '1px solid #e8e8e8', borderRadius: '8px', overflow: 'hidden' },
  sectionHeader: {
    background: '#2b2b2b', padding: '8px 12px', display: 'flex',
    alignItems: 'center', gap: '8px', cursor: 'pointer',
  },
  sectionHeaderName: { flex: 1, color: '#f5c518', fontWeight: 700, fontSize: '13px' },
  sectionHeaderTotal: { color: '#fff', fontSize: '13px', fontWeight: 600 },

  itemRow: {
    display: 'flex', alignItems: 'center', gap: '4px',
    padding: '5px 8px', borderBottom: '1px solid #f0f0f0',
  },
  col: { display: 'flex', alignItems: 'center' },
  colDesc: { flex: 1 },
  colLW: { width: '52px' },
  colArea: { width: '52px' },
  colRate: { width: '72px' },
  colAmt: { width: '88px' },

  input: {
    width: '100%', border: '1px solid #e0e0e0', borderRadius: '4px',
    padding: '4px 6px', fontSize: '12px', background: '#fff', outline: 'none',
  },
  dash: { color: '#bbb', display: 'block', textAlign: 'center', width: '100%' },
  lsmTag: {
    fontSize: '10px', background: '#eee', borderRadius: '3px',
    padding: '1px 4px', color: '#888',
  },
  deleteBtn: {
    background: 'none', border: 'none', cursor: 'pointer', color: '#ccc',
    padding: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: '28px', height: '28px',
    transition: 'color 0.1s',
  },
  addItemBtn: {
    display: 'flex', alignItems: 'center', gap: '4px', margin: '6px 8px',
    background: 'none', border: '1px dashed #ccc', borderRadius: '4px',
    padding: '4px 10px', fontSize: '12px', color: '#888', cursor: 'pointer',
  },

  // Summary
  summaryTable: { width: '100%', borderCollapse: 'collapse', marginBottom: '16px' },
  summaryLabel: { padding: '6px 0', fontSize: '13px', color: '#444' },
  summaryValue: { padding: '6px 0', textAlign: 'right', fontSize: '13px', color: '#2b2b2b' },
  summaryDivider: { borderTop: '1px solid #eee', height: '1px' },

  discountBlock: {
    background: '#f9f9f9', borderRadius: '8px', padding: '12px', marginBottom: '16px',
  },
  discountTitle: { fontSize: '12px', color: '#888', marginBottom: '8px', fontWeight: 600 },
  discountRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  discountSelect: {
    border: '1px solid #ddd', borderRadius: '6px', padding: '6px 10px',
    fontSize: '13px', background: '#fff', outline: 'none',
  },
  discountInput: {
    border: '1px solid #ddd', borderRadius: '6px', padding: '6px 10px',
    fontSize: '13px', width: '120px', outline: 'none',
  },
  discountAmt: { color: '#cc4444', fontSize: '13px', fontWeight: 600 },

  finalBlock: {
    background: '#2b2b2b', borderRadius: '8px', padding: '14px 16px',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    marginBottom: '16px',
  },
  finalLabel: { color: '#ddd', fontSize: '14px', fontWeight: 600 },
  finalAmount: { color: '#f5c518', fontSize: '22px', fontWeight: 800 },

  paymentBlock: {
    border: '1px solid #e0e0e0', borderRadius: '8px', overflow: 'hidden',
    marginBottom: '16px',
  },
  paymentTitle: {
    background: '#f5c518', padding: '8px 12px',
    fontSize: '12px', fontWeight: 700, color: '#2b2b2b',
  },
  paymentRow: {
    display: 'flex', alignItems: 'center', padding: '6px 12px',
    borderBottom: '1px solid #f0f0f0', fontSize: '12px', gap: '8px',
  },
  paymentStage: { width: '56px', fontWeight: 600, color: '#2b2b2b' },
  paymentLabel: { flex: 1, color: '#555' },
  paymentPct: { width: '32px', textAlign: 'right', color: '#888' },
  paymentAmt: { width: '90px', textAlign: 'right', fontWeight: 600, color: '#2b2b2b' },

  notesLabel: { fontSize: '12px', color: '#888', display: 'block', marginBottom: '4px' },
  notesArea: {
    width: '100%', border: '1px solid #ddd', borderRadius: '6px',
    padding: '8px', fontSize: '13px', resize: 'vertical', outline: 'none',
    boxSizing: 'border-box',
  },

  // Footer
  footer: {
    padding: '12px 16px', borderTop: '1px solid #eee', background: '#fafafa',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  },
  printBtn: {
    display: 'flex', alignItems: 'center', gap: '6px',
    border: '1px solid #ddd', background: '#fff', borderRadius: '6px',
    padding: '8px 14px', fontSize: '13px', cursor: 'pointer', color: '#555',
  },
  saveBtn: {
    display: 'flex', alignItems: 'center', gap: '6px',
    background: '#f5c518', border: 'none', borderRadius: '6px',
    padding: '8px 18px', fontSize: '13px', fontWeight: 700,
    cursor: 'pointer', color: '#2b2b2b',
  },
};

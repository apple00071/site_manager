import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { verifyPermission } from '@/lib/rbac';
import { calculateQuotationTotals } from '@/lib/quotationTotals';
import { canAccessBranch } from '@/lib/branch-helper';

export const dynamic = 'force-dynamic';

// Helper: Verify if user has permission to modify an approved lead's quotation
async function checkAdminIfApproved(userId: string, leadId: string): Promise<{ allowed: boolean; error?: string }> {
  const { data: lead } = await supabaseAdmin
    .from('quotation_leads')
    .select('status')
    .eq('id', leadId)
    .single();

  if (lead && lead.status === 'Approved') {
    const permCheck = await verifyPermission(userId, 'crm.edit_approved');
    if (!permCheck.allowed) {
      return {
        allowed: false,
        error: 'This quotation is approved. Only administrators or users with "crm.edit_approved" permission can modify approved quotations.'
      };
    }
  }
  return { allowed: true };
}

// GET /api/quotations?lead_id=xxx — fetch quotations for a lead (with items)
export async function GET(request: NextRequest) {
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const [permView, permLead] = await Promise.all([
    verifyPermission(user, 'crm.view'),
    verifyPermission(user, 'leads.create'),
  ]);
  if (!user.isAdmin && !permView.allowed && !permLead.allowed) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const leadId = request.nextUrl.searchParams.get('lead_id');
  if (!leadId) return NextResponse.json({ error: 'lead_id required' }, { status: 400 });

  const { data: leadRow } = await supabaseAdmin
    .from('quotation_leads')
    .select('id, branch')
    .eq('id', leadId)
    .maybeSingle();
  if (!leadRow) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
  if (!canAccessBranch(user, (leadRow as any).branch)) {
    return NextResponse.json({ error: 'Forbidden: Lead belongs to another branch' }, { status: 403 });
  }

  const { data: quotations, error } = await supabaseAdmin
    .from('quotations')
    .select('*, quotation_items(*)')
    .eq('lead_id', leadId)
    .order('version', { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data: quotations });
}

// POST /api/quotations — create quotation (or new version if one exists)
export async function POST(request: NextRequest) {
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const [permManage, permLead] = await Promise.all([
    verifyPermission(user, 'crm.manage'),
    verifyPermission(user, 'leads.create'),
  ]);
  if (!user.isAdmin && !permManage.allowed && !permLead.allowed) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await request.json();
  const { lead_id, items, discount_type, discount_value, gst_rate, waive_gst, notes, material_specs } = body;

  if (!lead_id || !Array.isArray(items)) {
    return NextResponse.json({ error: 'lead_id and items required' }, { status: 400 });
  }

  if (items.length === 0) {
    return NextResponse.json({ error: 'Quotation must include at least one item' }, { status: 400 });
  }

  if (Number(discount_value) < 0 || Number(gst_rate) < 0 || items.some((i: any) => Number(i.amount) < 0 || Number(i.rate) < 0)) {
    return NextResponse.json({ error: 'Amounts, rates, discount, and GST cannot be negative' }, { status: 400 });
  }

  const { data: leadRow } = await supabaseAdmin
    .from('quotation_leads')
    .select('id, branch')
    .eq('id', lead_id)
    .maybeSingle();
  if (!leadRow) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
  if (!canAccessBranch(user, (leadRow as any).branch)) {
    return NextResponse.json({ error: 'Forbidden: Lead belongs to another branch' }, { status: 403 });
  }

  // Once quotation is approved, only admin or users with crm.edit_approved can create new versions or modify
  const check = await checkAdminIfApproved(user.id, lead_id);
  if (!check.allowed) {
    return NextResponse.json({ error: check.error }, { status: 403 });
  }

  // Get current max version for this lead
  const { data: existing } = await supabaseAdmin
    .from('quotations')
    .select('version')
    .eq('lead_id', lead_id)
    .order('version', { ascending: false })
    .limit(1);

  const nextVersion = existing && existing.length > 0 ? existing[0].version + 1 : 1;

  // Compute totals (GST added on subtotal first, then discount applied on Subtotal + GST)
  const subtotal = items.reduce((sum: number, item: any) => sum + Number(item.amount || 0), 0);
  const discType = discount_type || 'none';
  const discVal = Number(discount_value) || 0;
  const gstR = Number(gst_rate) || 0;
  const isWaiveGst = Boolean(waive_gst || material_specs?._waive_gst);
  const totals = calculateQuotationTotals(subtotal, discType, discVal, gstR, isWaiveGst);
  const gstAmt = totals.gstAmount;
  const finalAmount = totals.finalAmount;

  const persistedSpecs = material_specs
    ? { ...material_specs, ...(isWaiveGst ? { _waive_gst: true } : {}) }
    : isWaiveGst
      ? { _waive_gst: true }
      : null;

  if (finalAmount <= 0) {
    return NextResponse.json({ error: 'Cannot save quotation: Total quotation amount must be greater than ₹0.' }, { status: 400 });
  }

  // Insert quotation
  const { data: quotation, error: qErr } = await supabaseAdmin
    .from('quotations')
    .insert({
      lead_id,
      version: nextVersion,
      subtotal,
      discount_type: discType,
      discount_value: discVal,
      gst_rate: gstR,
      gst_amount: gstAmt,
      final_amount: finalAmount,
      notes: notes || '',
      material_specs: persistedSpecs,
      created_by: user.id,
    })
    .select()
    .single();

  if (qErr) return NextResponse.json({ error: qErr.message }, { status: 500 });

  // Insert items
  const itemRows = items.map((item: any, idx: number) => ({
    quotation_id: quotation.id,
    section: item.section,
    item_name: item.item_name,
    is_lumpsum: !!item.is_lumpsum,
    length_ft: item.is_lumpsum ? null : (Number(item.length_ft) || null),
    width_ft: item.is_lumpsum ? null : (Number(item.width_ft) || null),
    area_sqft: Number(item.area_sqft) || 0,
    unit: item.unit || 'sqft',
    rate: Number(item.rate) || 0,
    amount: Number(item.amount) || 0,
    sort_order: idx,
  }));

  const { error: itemErr } = await supabaseAdmin.from('quotation_items').insert(itemRows);
  if (itemErr) return NextResponse.json({ error: itemErr.message }, { status: 500 });

  // Check if lead is already approved to keep approved_value in sync
  const { data: currentLead } = await supabaseAdmin
    .from('quotation_leads')
    .select('status')
    .eq('id', lead_id)
    .single();

  const leadUpdates: any = {
    quote_value: finalAmount,
    latest_quotation_id: quotation.id,
    quote_version: nextVersion,
    updated_at: new Date().toISOString(),
  };
  if (currentLead?.status === 'Approved') {
    leadUpdates.approved_value = finalAmount;
  }

  // Update lead
  await supabaseAdmin
    .from('quotation_leads')
    .update(leadUpdates)
    .eq('id', lead_id);

  return NextResponse.json({ data: { ...quotation, quotation_items: itemRows } });
}

// PUT /api/quotations — update existing quotation version in-place
export async function PUT(request: NextRequest) {
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const [permManage, permLead] = await Promise.all([
    verifyPermission(user, 'crm.manage'),
    verifyPermission(user, 'leads.create'),
  ]);
  if (!user.isAdmin && !permManage.allowed && !permLead.allowed) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await request.json();
  const { id, lead_id, items, discount_type, discount_value, gst_rate, waive_gst, notes, material_specs } = body;

  if (!id || !lead_id || !Array.isArray(items)) {
    return NextResponse.json({ error: 'id, lead_id and items required' }, { status: 400 });
  }

  if (Number(discount_value) < 0 || Number(gst_rate) < 0 || items.some((i: any) => Number(i.amount) < 0 || Number(i.rate) < 0)) {
    return NextResponse.json({ error: 'Amounts, rates, discount, and GST cannot be negative' }, { status: 400 });
  }

  const { data: leadRow } = await supabaseAdmin
    .from('quotation_leads')
    .select('id, branch')
    .eq('id', lead_id)
    .maybeSingle();
  if (!leadRow) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
  if (!canAccessBranch(user, (leadRow as any).branch)) {
    return NextResponse.json({ error: 'Forbidden: Lead belongs to another branch' }, { status: 403 });
  }

  if (items.length === 0) {
    return NextResponse.json({ error: 'Quotation must include at least one item' }, { status: 400 });
  }

  // Once quotation is approved, only admin or users with crm.edit_approved can modify
  const check = await checkAdminIfApproved(user.id, lead_id);
  if (!check.allowed) {
    return NextResponse.json({ error: check.error }, { status: 403 });
  }

  // Compute totals (GST added on subtotal first, then discount applied on Subtotal + GST)
  const subtotal = items.reduce((sum: number, item: any) => sum + Number(item.amount || 0), 0);
  const discType = discount_type || 'none';
  const discVal = Number(discount_value) || 0;
  const gstR = Number(gst_rate) || 0;
  const isWaiveGst = Boolean(waive_gst || material_specs?._waive_gst);
  const totals = calculateQuotationTotals(subtotal, discType, discVal, gstR, isWaiveGst);
  const gstAmt = totals.gstAmount;
  const finalAmount = totals.finalAmount;

  const persistedSpecs = material_specs
    ? { ...material_specs, ...(isWaiveGst ? { _waive_gst: true } : {}) }
    : isWaiveGst
      ? { _waive_gst: true }
      : null;

  if (finalAmount <= 0) {
    return NextResponse.json({ error: 'Cannot save quotation: Total quotation amount must be greater than ₹0.' }, { status: 400 });
  }

  // Update existing quotation
  const { data: quotation, error: qErr } = await supabaseAdmin
    .from('quotations')
    .update({
      subtotal,
      discount_type: discType,
      discount_value: discVal,
      gst_rate: gstR,
      gst_amount: gstAmt,
      final_amount: finalAmount,
      notes: notes || '',
      material_specs: persistedSpecs,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('lead_id', lead_id)
    .select()
    .single();

  if (qErr) return NextResponse.json({ error: qErr.message }, { status: 500 });

  // Replace item rows
  await supabaseAdmin.from('quotation_items').delete().eq('quotation_id', id);

  const itemRows = items.map((item: any, idx: number) => ({
    quotation_id: id,
    section: item.section,
    item_name: item.item_name,
    is_lumpsum: !!item.is_lumpsum,
    length_ft: item.is_lumpsum ? null : (Number(item.length_ft) || null),
    width_ft: item.is_lumpsum ? null : (Number(item.width_ft) || null),
    area_sqft: Number(item.area_sqft) || 0,
    unit: item.unit || 'sqft',
    rate: Number(item.rate) || 0,
    amount: Number(item.amount) || 0,
    sort_order: idx,
  }));

  const { error: itemErr } = await supabaseAdmin.from('quotation_items').insert(itemRows);
  if (itemErr) return NextResponse.json({ error: itemErr.message }, { status: 500 });

  // Check if lead is already approved to keep approved_value in sync
  const { data: currentLead } = await supabaseAdmin
    .from('quotation_leads')
    .select('status')
    .eq('id', lead_id)
    .single();

  const leadUpdates: any = {
    quote_value: finalAmount,
    latest_quotation_id: quotation.id,
    updated_at: new Date().toISOString(),
  };
  if (currentLead?.status === 'Approved') {
    leadUpdates.approved_value = finalAmount;
  }

  // Update lead
  await supabaseAdmin
    .from('quotation_leads')
    .update(leadUpdates)
    .eq('id', lead_id);

  return NextResponse.json({ data: { ...quotation, quotation_items: itemRows } });
}

// DELETE /api/quotations?id=xxx — delete a specific quotation version
export async function DELETE(request: NextRequest) {
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const permManage = await verifyPermission(user, 'crm.manage');
  if (!user.isAdmin && !permManage.allowed) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const id = request.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

  const { data: qData } = await supabaseAdmin
    .from('quotations')
    .select('lead_id')
    .eq('id', id)
    .single();

  if (qData?.lead_id) {
    const { data: leadRow } = await supabaseAdmin
      .from('quotation_leads')
      .select('branch')
      .eq('id', qData.lead_id)
      .maybeSingle();
    if (leadRow && !canAccessBranch(user, (leadRow as any).branch)) {
      return NextResponse.json({ error: 'Forbidden: Lead belongs to another branch' }, { status: 403 });
    }
    const check = await checkAdminIfApproved(user.id, qData.lead_id);
    if (!check.allowed) {
      return NextResponse.json({ error: check.error }, { status: 403 });
    }
  }

  const { error } = await supabaseAdmin.from('quotations').delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}

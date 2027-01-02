import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { supabaseAdmin } from '@/lib/supabase-server';
import { isValidBranch, DEFAULT_BRANCH } from '@/lib/branch-constants';
import { NotificationService } from '@/lib/notificationService';

export const dynamic = 'force-dynamic';

const VALID_STATUSES = ['Draft', 'Sent', 'Follow-up', 'Approved', 'Rejected', 'On Hold'] as const;

const ALLOWED_UPDATE_COLUMNS = [
  'client_name',
  'phone',
  'site_project',
  'area_sqft',
  'quote_value',
  'status',
  'approved_value',
  'assigned_by',
  'follow_up_1',
  'follow_up_2',
  'follow_up_3',
  'remarks',
  'branch',
  'floor_plan_url',
  'floor_plan_name',
  'attachments',
] as const;

function verifyApiKey(request: NextRequest): { ok: true } | { ok: false; status: number; error: string } {
  const expectedKey = process.env.CRM_API_KEY?.trim();
  if (!expectedKey) {
    return { ok: false, status: 503, error: 'CRM_API_KEY is not configured on the server.' };
  }

  const headerKey = request.headers.get('x-api-key')?.trim();
  const authHeader = request.headers.get('authorization')?.trim();
  const bearerKey = authHeader?.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : undefined;

  const providedKey = headerKey || bearerKey;
  if (!providedKey) {
    return { ok: false, status: 401, error: 'Missing API key. Provide x-api-key or Authorization: Bearer <key>.' };
  }

  const expectedBuf = Buffer.from(expectedKey);
  const providedBuf = Buffer.from(providedKey);
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, status: 401, error: 'Invalid API key.' };
  }

  return { ok: true };
}

async function generateNextRefNo(): Promise<string> {
  const year = new Date().getFullYear();
  const refPrefix = `AI/QTN/${year}/`;

  const { data: latestLeads } = await supabaseAdmin!
    .from('quotation_leads')
    .select('ref_no')
    .like('ref_no', `${refPrefix}%`)
    .order('ref_no', { ascending: false })
    .limit(1);

  let nextSeq = 1;
  if (latestLeads && latestLeads.length > 0 && latestLeads[0].ref_no) {
    const parts = latestLeads[0].ref_no.split('/');
    const parsedSeq = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(parsedSeq)) nextSeq = parsedSeq + 1;
  }

  return `${refPrefix}${String(nextSeq).padStart(3, '0')}`;
}

export async function GET(request: NextRequest) {
  const auth = verifyApiKey(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }
  if (!supabaseAdmin) {
    return NextResponse.json({ success: false, error: 'Database connection failed' }, { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id')?.trim();
  const refNo = searchParams.get('ref_no')?.trim();
  const phone = searchParams.get('phone')?.trim();
  const branch = searchParams.get('branch')?.trim();
  const status = searchParams.get('status')?.trim();
  const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50', 10) || 50));
  const offset = Math.max(0, parseInt(searchParams.get('offset') || '0', 10) || 0);

  if (!id && !refNo && !phone) {
    return NextResponse.json(
      { success: false, error: 'Provide phone, ref_no, or id to look up a lead.' },
      { status: 400 }
    );
  }

  let query = supabaseAdmin
    .from('quotation_leads')
    .select('*')
    .order('created_date', { ascending: false })
    .order('ref_no', { ascending: false });

  if (id) query = query.eq('id', id);
  if (refNo) query = query.eq('ref_no', refNo);
  if (phone) {
    const digits = phone.replace(/\D/g, '');
    const searchTerm = digits.length >= 10 ? digits.slice(-10) : phone;
    query = query.ilike('phone', `%${searchTerm}%`);
  }
  if (branch && isValidBranch(branch)) query = query.eq('branch', branch);
  if (status && VALID_STATUSES.includes(status as any)) query = query.eq('status', status);

  query = query.range(offset, offset + limit - 1);

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    count: data?.length || 0,
    data: data || [],
  });
}

export async function POST(request: NextRequest) {
  const auth = verifyApiKey(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }
  if (!supabaseAdmin) {
    return NextResponse.json({ success: false, error: 'Database connection failed' }, { status: 500 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const clientName = String(body.client_name || body.name || '').trim();
  const phone = String(body.phone || '').trim();

  if (!clientName && !phone) {
    return NextResponse.json(
      { success: false, error: 'At least client_name or phone is required.' },
      { status: 400 }
    );
  }

  const status = VALID_STATUSES.includes(body.status) ? body.status : 'Draft';
  const branch = isValidBranch(body.branch) ? body.branch : DEFAULT_BRANCH;
  const quoteValue = Number(body.quote_value) || 0;
  const approvedValue = Number(body.approved_value) || 0;

  if (status === 'Approved' && quoteValue <= 0 && approvedValue <= 0) {
    return NextResponse.json(
      { success: false, error: 'Cannot create an Approved lead with ₹0 quote_value and approved_value.' },
      { status: 400 }
    );
  }

  const ref_no = body.ref_no ? String(body.ref_no).trim() : await generateNextRefNo();

  const newLead: Record<string, any> = {
    ref_no,
    created_date: body.created_date || new Date().toISOString().split('T')[0],
    client_name: clientName || phone,
    phone,
    site_project: String(body.site_project || '').trim(),
    area_sqft: Number(body.area_sqft) || 0,
    quote_value: quoteValue,
    status,
    approved_value: approvedValue,
    assigned_by: String(body.assigned_by || 'WhatsApp Automation').trim(),
    follow_up_1: String(body.follow_up_1 || '').trim(),
    follow_up_2: String(body.follow_up_2 || '').trim(),
    follow_up_3: String(body.follow_up_3 || '').trim(),
    remarks: String(body.remarks || '').trim(),
    branch,
    ...(body.floor_plan_url ? { floor_plan_url: String(body.floor_plan_url).trim() } : {}),
    ...(body.floor_plan_name ? { floor_plan_name: String(body.floor_plan_name).trim() } : {}),
    ...(Array.isArray(body.attachments) ? { attachments: body.attachments } : {}),
  };

  const { data, error } = await supabaseAdmin
    .from('quotation_leads')
    .insert(newLead)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  try {
    const adminIds = await NotificationService.getAdminAndHrUserIds(branch);
    for (const recipientId of adminIds) {
      await NotificationService.createNotification({
        userId: recipientId,
        title: 'New Lead Created (WhatsApp)',
        message: `WhatsApp automation created a lead: "${data.client_name}" (${data.site_project || 'General Project'}).`,
        type: 'general',
        relatedId: data.id,
        relatedType: 'crm',
        metadata: { leadId: data.id, source: 'whatsapp_api' },
      });
    }
  } catch (notifErr) {
    console.warn('Failed to notify admins for WhatsApp lead:', notifErr);
  }

  return NextResponse.json({ success: true, data }, { status: 201 });
}

async function handleUpdate(request: NextRequest) {
  const auth = verifyApiKey(request);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }
  if (!supabaseAdmin) {
    return NextResponse.json({ success: false, error: 'Database connection failed' }, { status: 500 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const { id, ref_no, phone } = body;
  if (!id && !ref_no && !phone) {
    return NextResponse.json(
      { success: false, error: 'Provide id, ref_no, or phone to identify the lead to update.' },
      { status: 400 }
    );
  }

  let targetQuery = supabaseAdmin
    .from('quotation_leads')
    .select('id, status, quote_value, approved_value')
    .order('created_date', { ascending: false })
    .limit(1);

  if (id) targetQuery = targetQuery.eq('id', id);
  else if (ref_no) targetQuery = targetQuery.eq('ref_no', ref_no);
  else {
    const digits = String(phone).replace(/\D/g, '');
    const searchTerm = digits.length >= 10 ? digits.slice(-10) : String(phone).trim();
    targetQuery = targetQuery.ilike('phone', `%${searchTerm}%`);
  }

  const { data: existingRows, error: findErr } = await targetQuery;
  if (findErr) {
    return NextResponse.json({ success: false, error: findErr.message }, { status: 500 });
  }
  if (!existingRows || existingRows.length === 0) {
    return NextResponse.json({ success: false, error: 'Lead not found.' }, { status: 404 });
  }

  const currentLead = existingRows[0];
  const updateFields: Record<string, any> = {};
  for (const key of ALLOWED_UPDATE_COLUMNS) {
    if (body[key] !== undefined) {
      updateFields[key] = body[key];
    }
  }

  if (updateFields.status !== undefined && !VALID_STATUSES.includes(updateFields.status)) {
    return NextResponse.json(
      { success: false, error: `Invalid status. Allowed: ${VALID_STATUSES.join(', ')}` },
      { status: 400 }
    );
  }
  if (updateFields.branch !== undefined && !isValidBranch(updateFields.branch)) {
    return NextResponse.json(
      { success: false, error: 'Invalid branch. Allowed: Kukatpally, AS Rao Nagar' },
      { status: 400 }
    );
  }

  if (updateFields.status === 'Approved') {
    const qVal = updateFields.quote_value !== undefined ? Number(updateFields.quote_value) : Number(currentLead.quote_value || 0);
    const aVal = updateFields.approved_value !== undefined ? Number(updateFields.approved_value) : Number(currentLead.approved_value || 0);
    if (qVal <= 0 && aVal <= 0) {
      return NextResponse.json(
        { success: false, error: 'Cannot approve lead with ₹0 quote_value and approved_value.' },
        { status: 400 }
      );
    }
  }

  if (Object.keys(updateFields).length === 0) {
    return NextResponse.json({ success: false, error: 'No valid fields provided to update.' }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin
    .from('quotation_leads')
    .update({ ...updateFields, updated_at: new Date().toISOString() })
    .eq('id', currentLead.id)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true, data });
}

export async function PATCH(request: NextRequest) {
  return handleUpdate(request);
}

export async function PUT(request: NextRequest) {
  return handleUpdate(request);
}

import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { canAccessBranch } from '@/lib/branch-helper';

export const dynamic = 'force-dynamic';

// GET /api/quotations/by-id?id=xxx — fetch a single quotation with items + lead
export async function GET(request: NextRequest) {
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { verifyPermission } = await import('@/lib/rbac');
  const perm = await verifyPermission(user, 'crm.view');
  if (!perm.allowed) return NextResponse.json({ error: 'Permission denied: crm.view required' }, { status: 403 });

  const id = request.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

  const { data, error } = await supabaseAdmin
    .from('quotations')
    .select('*, quotation_items(*), quotation_leads!lead_id(*)')
    .eq('id', id)
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const leadBranch = (data as any).quotation_leads?.branch;
  if (!canAccessBranch(user, leadBranch)) {
    return NextResponse.json({ error: 'Forbidden: Quotation belongs to another branch' }, { status: 403 });
  }

  return NextResponse.json({ data });
}

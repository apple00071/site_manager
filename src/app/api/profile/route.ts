import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { invalidateUsersCache } from '@/app/api/admin/users/route';

export const dynamic = 'force-dynamic';

export async function GET() {
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Database connection failed' }, { status: 500 });
  }

  const { data: profile, error } = await supabaseAdmin
    .from('users')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const { data: authRes } = await supabaseAdmin.auth.admin.getUserById(user.id);
  const meta = authRes?.user?.user_metadata || {};

  return NextResponse.json({
    id: user.id,
    email: authRes?.user?.email || profile?.email || user.email || '',
    full_name: profile?.full_name || meta.full_name || '',
    phone_number: profile?.phone_number || meta.phone_number || '',
    dob: profile?.dob || meta.dob || '',
    date_of_joining: profile?.date_of_joining || meta.date_of_joining || '',
    blood_group: profile?.blood_group || meta.blood_group || '',
    emergency_contact_number: profile?.emergency_contact_number || meta.emergency_contact_number || '',
    address: profile?.address || meta.address || '',
    role: profile?.role || user.role || 'employee',
  });
}

export async function PATCH(request: NextRequest) {
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Database connection failed' }, { status: 500 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const full_name = String(body.full_name || '').trim();
  if (!full_name) {
    return NextResponse.json({ error: 'Full name is required' }, { status: 400 });
  }

  const updatePayload: Record<string, any> = {
    full_name,
    phone_number: body.phone_number || null,
    dob: body.dob || null,
    date_of_joining: body.date_of_joining || null,
    blood_group: body.blood_group || null,
    emergency_contact_number: body.emergency_contact_number || null,
    address: body.address || null,
    updated_at: new Date().toISOString(),
  };

  let { error: profileError } = await supabaseAdmin
    .from('users')
    .update(updatePayload)
    .eq('id', user.id);

  if (profileError && profileError.code === '42703') {
    delete updatePayload.date_of_joining;
    delete updatePayload.dob;
    delete updatePayload.blood_group;
    delete updatePayload.emergency_contact_number;
    delete updatePayload.address;
    const retry = await supabaseAdmin
      .from('users')
      .update(updatePayload)
      .eq('id', user.id);
    profileError = retry.error;
  }

  if (profileError) {
    return NextResponse.json({ error: profileError.message || 'Failed to update profile' }, { status: 500 });
  }

  const { data: existingAuth } = await supabaseAdmin.auth.admin.getUserById(user.id);
  const existingMeta = existingAuth?.user?.user_metadata || {};

  const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
    user_metadata: {
      ...existingMeta,
      full_name,
      phone_number: body.phone_number || null,
      dob: body.dob || null,
      date_of_joining: body.date_of_joining || null,
      blood_group: body.blood_group || null,
      emergency_contact_number: body.emergency_contact_number || null,
      address: body.address || null,
    },
  });

  if (metaError) {
    console.warn('Could not sync auth user_metadata:', metaError.message);
  }

  invalidateUsersCache();
  return NextResponse.json({ success: true });
}

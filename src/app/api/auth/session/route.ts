import { NextResponse } from 'next/server';
import { createNoCacheResponse } from '@/lib/apiHelpers';
import { createAuthenticatedClient, supabaseAdmin } from '@/lib/supabase-server';

// Force dynamic rendering - never cache authentication checks
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = await createAuthenticatedClient();

    const { data: { user }, error } = await supabase.auth.getUser();
    const { data: { session } } = await supabase.auth.getSession();

    if (error || !user || !session) {
      return createNoCacheResponse({ authenticated: false }, { status: 200 });
    }

    let dbUser: any = null;
    if (supabaseAdmin) {
      const { data } = await supabaseAdmin
        .from('users')
        .select('branch, role, designation, full_name, is_active')
        .eq('id', user.id)
        .maybeSingle();
      dbUser = data;
    }

    if (dbUser?.is_active === false) {
      return createNoCacheResponse({ authenticated: false, deactivated: true }, { status: 200 });
    }

    const enrichedUser = {
      ...user,
      branch: dbUser?.branch || user.user_metadata?.branch || undefined,
      role: dbUser?.role || user.user_metadata?.role || 'employee',
      designation: dbUser?.designation || user.user_metadata?.designation || '',
      full_name: dbUser?.full_name || user.user_metadata?.full_name || user.email?.split('@')[0] || 'User',
    };

    return createNoCacheResponse({ authenticated: true, user: enrichedUser }, { status: 200 });
  } catch (err: any) {
    return createNoCacheResponse({ error: 'Unexpected error' }, { status: 500 });
  }
}

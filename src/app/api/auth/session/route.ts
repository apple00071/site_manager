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
        .select('branch, role, role_id, designation, full_name, is_active, roles:role_id(name)')
        .eq('id', user.id)
        .maybeSingle();
      dbUser = data;
    }

    if (dbUser?.is_active === false) {
      return createNoCacheResponse({ authenticated: false, deactivated: true }, { status: 200 });
    }

    const roleName = (dbUser?.roles as any)?.name || dbUser?.role || user.user_metadata?.role || 'employee';
    const isAdmin =
      dbUser?.role?.toLowerCase() === 'admin' ||
      (dbUser?.roles as any)?.name?.toLowerCase() === 'admin' ||
      user.user_metadata?.role?.toLowerCase() === 'admin';

    let permissionsMap: Record<string, boolean> = isAdmin ? { '*': true } : {};
    if (!isAdmin && dbUser?.role_id && supabaseAdmin) {
      const { data: rolePermissions } = await supabaseAdmin
        .from('role_permissions')
        .select('permissions(code)')
        .eq('role_id', dbUser.role_id);
      rolePermissions?.forEach((rp: any) => {
        if (rp.permissions?.code) {
          permissionsMap[rp.permissions.code] = true;
        }
      });
    }

    const enrichedUser = {
      ...user,
      branch: dbUser?.branch || user.user_metadata?.branch || undefined,
      role: isAdmin ? 'admin' : (dbUser?.role || user.user_metadata?.role || 'employee'),
      roleName,
      isAdmin,
      permissions: permissionsMap,
      designation: dbUser?.designation || user.user_metadata?.designation || '',
      full_name: dbUser?.full_name || user.user_metadata?.full_name || user.email?.split('@')[0] || 'User',
    };

    return createNoCacheResponse({ authenticated: true, user: enrichedUser }, { status: 200 });
  } catch (err: any) {
    return createNoCacheResponse({ error: 'Unexpected error' }, { status: 500 });
  }
}

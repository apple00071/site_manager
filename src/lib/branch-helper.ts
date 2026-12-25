import { NextRequest } from 'next/server';
import { AuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { Branch, BranchFilter, DEFAULT_BRANCH, isValidBranch, isSuperAdminUser } from '@/lib/branch-constants';

/**
 * Resolves the active branch for a request:
 * - For non-super-admins: STRICTLY returns their assigned branch (or DEFAULT_BRANCH).
 * - For super-admins: Reads from x-branch header, ?branch query param, or active_branch cookie. Defaults to 'all'.
 */
export function getActiveBranch(request: NextRequest, user: AuthUser): BranchFilter {
  if (isSuperAdminUser(user)) {
    // 1. Header
    const headerBranch = request.headers.get('x-branch');
    if (headerBranch === 'all' || isValidBranch(headerBranch)) {
      return headerBranch as BranchFilter;
    }

    // 2. Query param
    const { searchParams } = new URL(request.url);
    const queryBranch = searchParams.get('branch');
    if (queryBranch === 'all' || isValidBranch(queryBranch)) {
      return queryBranch as BranchFilter;
    }

    // 3. Cookie
    const cookieBranch = request.cookies.get('active_branch')?.value;
    if (cookieBranch === 'all' || isValidBranch(cookieBranch)) {
      return cookieBranch as BranchFilter;
    }

    return 'all';
  }

  // Non-super-admin user: strictly scoped to their assigned branch
  const userBranch = user.branch || user.user_metadata?.branch;
  if (isValidBranch(userBranch)) {
    return userBranch;
  }

  return DEFAULT_BRANCH;
}

/**
 * Verifies whether a user is allowed to access/modify a record in `targetBranch`.
 * Super admins can access any branch; non-super-admins are restricted to their assigned branch.
 */
export function canAccessBranch(user: AuthUser, targetBranch?: string | null): boolean {
  if (isSuperAdminUser(user)) return true;
  if (!targetBranch || !isValidBranch(targetBranch)) return true;
  const userBranch = isValidBranch(user.branch)
    ? user.branch
    : isValidBranch(user.user_metadata?.branch)
    ? user.user_metadata?.branch
    : DEFAULT_BRANCH;
  return targetBranch === userBranch;
}

export async function verifyProjectBranchAccess(
  user: AuthUser,
  projectId: string
): Promise<{ allowed: true; project: any } | { allowed: false; status: number; error: string }> {
  if (!supabaseAdmin) return { allowed: false, status: 500, error: 'Database connection failed' };
  const { data: project, error } = await supabaseAdmin
    .from('projects')
    .select('id, branch')
    .eq('id', projectId)
    .maybeSingle();
  if (error || !project) return { allowed: false, status: 404, error: 'Project not found' };
  if (!canAccessBranch(user, (project as any).branch)) {
    return { allowed: false, status: 403, error: 'Forbidden: Project belongs to another branch' };
  }
  return { allowed: true, project };
}

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseAdmin, getAuthUser } from '@/lib/supabase-server';
import { verifyPermission, hasAnyPermission } from '@/lib/rbac';
import { PERMISSION_NODES } from '../../../lib/rbac-constants';
import { NotificationService } from '@/lib/notificationService';
import { sendSnagWhatsAppNotification } from '@/lib/whatsapp';
import { getActiveBranch } from '@/lib/branch-helper';

export const dynamic = 'force-dynamic';

const snagSchema = z.object({
    project_id: z.string().uuid().optional().nullable(),
    site_name: z.string().optional().nullable(),
    client_name: z.string().optional().nullable(),
    customer_phone: z.string().optional().nullable(),
    description: z.string().min(1, 'Description is required'),
    location: z.string().optional().nullable(),
    category: z.string().optional().nullable(),
    priority: z.enum(['low', 'medium', 'high']).default('medium'),
    assigned_to_user_id: z.string().uuid().optional().nullable(),
    photos: z.array(z.string()).default([]),
    status: z.enum(['open', 'assigned', 'resolved', 'verified', 'closed']).default('open'),
    resolved_photos: z.array(z.string()).optional(),
    resolved_description: z.string().optional(),
});

// Helper to check project access
async function checkProjectAccess(userId: string, projectId: string | null, userRole: string) {
    if (!projectId) return true; // Global/Unassigned snags accessible to all auth users? Or just admin/creator?
    if (userRole === 'admin') return true;
    const { data } = await supabaseAdmin
        .from('project_members')
        .select('permissions')
        .eq('project_id', projectId)
        .eq('user_id', userId)
        .single();
    return !!data;
}

// GET /api/snags?project_id=xxx OR /api/snags?all=true
export async function GET(request: NextRequest) {
    try {
        const { user, error: authError, role } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        const projectId = searchParams.get('project_id');
        const fetchAll = searchParams.get('all') === 'true';
        const userIdFilter = searchParams.get('user_id');

        // NOTE: If both missing, maybe return user's created snags or empty?
        // Current logic requires one.
        if (!projectId && !fetchAll) {
            return NextResponse.json({ error: 'project_id or all=true is required' }, { status: 400 });
        }

        const isAdmin = role === 'admin';
        const canViewAll = isAdmin || (await hasAnyPermission(user.id, [PERMISSION_NODES.SNAGS_VIEW_ALL]));
        const canView = canViewAll || (await hasAnyPermission(user.id, [PERMISSION_NODES.SNAGS_VIEW]));

        if (!canView) {
            return NextResponse.json({ error: 'Permission denied: snags.view or snags.view_all is required' }, { status: 403 });
        }

        let query = supabaseAdmin
            .from('snags')
            .select(`
                *,
                created_by_user:users!snags_created_by_fkey(id, full_name, branch),
                assigned_to_user:users!snags_assigned_to_user_id_fkey(id, full_name, branch),
                project:projects(id, title, branch, creator:created_by(id, full_name, branch))
            `)
            .order('created_at', { ascending: false });

        if (projectId) {
            // Check specific project access
            const hasAccess = await checkProjectAccess(user.id, projectId, role || '');
            if (!hasAccess) {
                return NextResponse.json({ error: 'Access denied' }, { status: 403 });
            }
            query = query.eq('project_id', projectId);

            // If user does not have view_all permission, only show snags assigned to them or created by them within this project
            if (!canViewAll) {
                query = query.or(`assigned_to_user_id.eq.${user.id},created_by.eq.${user.id}`);
            }
        } else if (userIdFilter && canViewAll) {
            // Admin or manager with view_all filtering specifically for a user's performance/360 view
            query = query.or(`assigned_to_user_id.eq.${userIdFilter},created_by.eq.${userIdFilter}`);
        } else if (fetchAll) {
            // For general snags view:
            // - If user has view_all, they see all snags across sites
            // - Otherwise, they ONLY see snags assigned to them or created by them
            if (!canViewAll) {
                query = query.or(`assigned_to_user_id.eq.${user.id},created_by.eq.${user.id}`);
            }
        }

        const { data, error } = await query;

        if (error) {
            if (error.code === '42P01') {
                return NextResponse.json({ snags: [], error: 'Table not found - Run migration' });
            }
            console.error('Error fetching snags:', error);
            return NextResponse.json({ error: 'Failed to fetch snags' }, { status: 500 });
        }

        const activeBranch = getActiveBranch(request, user);
        let filteredSnags = data || [];
        if (activeBranch !== 'all' && !projectId) {
            filteredSnags = filteredSnags.filter((s: any) => {
                if (s.branch) return s.branch === activeBranch;
                if (s.project?.branch) return s.project.branch === activeBranch;
                if (s.project?.creator?.branch) return s.project.creator.branch === activeBranch;
                // Prioritize assigned user: if admin created it, it belongs to the assigned employee's branch
                if (s.assigned_to_user?.branch) return s.assigned_to_user.branch === activeBranch;
                if (s.created_by_user?.branch) return s.created_by_user.branch === activeBranch;
                const text = `${s.site_name || ''} ${s.location || ''} ${s.description || ''} ${s.project?.title || ''}`.toLowerCase();
                if (text.includes(activeBranch.toLowerCase())) return true;
                if (activeBranch === 'Kukatpally') {
                    return !text.includes('as rao nagar');
                }
                return false;
            });
        }

        return NextResponse.json({ snags: filteredSnags });
    } catch (error) {
        console.error('Unexpected error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// POST /api/snags - Create Snag
export async function POST(request: NextRequest) {
    try {
        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const validationResult = snagSchema.safeParse(body);

        if (!validationResult.success) {
            return NextResponse.json(
                { error: 'Validation failed', details: validationResult.error.flatten() },
                { status: 400 }
            );
        }

        const { project_id, assigned_to_user_id, site_name, customer_phone, ...snagData } = validationResult.data;

        // RBAC: Check snags.create permission
        const permResult = await verifyPermission(
            user.id,
            PERMISSION_NODES.SNAGS_CREATE,
            project_id || undefined
        );

        if (!permResult.allowed) {
            return NextResponse.json({ error: permResult.message }, { status: 403 });
        }

        const activeBranch = getActiveBranch(request, user);
        const branchToSave = (body as any).branch || (activeBranch !== 'all' ? activeBranch : (user.branch || 'Kukatpally'));

        const snagPayload: any = {
            ...snagData,
            project_id: project_id || null,
            site_name: site_name || null,
            customer_phone: customer_phone || null,
            created_by: user.id,
            assigned_to_user_id: assigned_to_user_id || null,
            status: assigned_to_user_id ? 'assigned' : 'open',
            branch: branchToSave,
        };

        // Create Snag
        let { data, error } = await supabaseAdmin
            .from('snags')
            .insert(snagPayload)
            .select()
            .single();

        if (error && error.code === '42703') {
            delete snagPayload.branch;
            const retry = await supabaseAdmin
                .from('snags')
                .insert(snagPayload)
                .select()
                .single();
            data = retry.data;
            error = retry.error;
        }

        if (error) {
            console.error('Error creating snag:', error);
            return NextResponse.json({ error: 'Failed to create snag' }, { status: 500 });
        }

        // --- NOTIFICATIONS ---
        try {
            let contextName = site_name || 'General Snag';
            if (project_id) {
                const { data: project } = await supabaseAdmin
                    .from('projects')
                    .select('title')
                    .eq('id', project_id)
                    .single();
                if (project) contextName = project.title;
            }

            const description = snagData.description || 'New snag reported';

            if (assigned_to_user_id) {
                await NotificationService.notifySnagAssigned(
                    assigned_to_user_id,
                    description,
                    contextName,
                    data.id,
                    !!project_id
                );
            }

            // Notify stakeholders about snag creation
            if (project_id) {
                const stakeholderIds = await NotificationService.getProjectStakeholders(project_id);
                const otherStakeholders = stakeholderIds.filter((id: string) => id !== user.id && id !== assigned_to_user_id);
                
                await Promise.allSettled(
                    otherStakeholders.map((id: string) => NotificationService.notifySnagCreated(
                        id,
                        description,
                        contextName,
                        data.id,
                        true
                    ))
                );
            } else {
                // If it's a global snag, notify all admins & HR
                const adminAndHrIds = await NotificationService.getAdminAndHrUserIds();
                    
                const notifyIds = adminAndHrIds
                    .filter((id: string) => id !== user.id && id !== assigned_to_user_id);
                    
                await Promise.allSettled(
                    notifyIds.map((id: string) => NotificationService.notifySnagCreated(
                        id,
                        description,
                        contextName,
                        data.id,
                        false
                    ))
                );
            }
        } catch (notifError) {
            console.error('Error sending snag creation notifications:', notifError);
        }

        return NextResponse.json({ snag: data }, { status: 201 });
    } catch (error) {
        console.error('Unexpected error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// PATCH /api/snags - Update Snag
export async function PATCH(request: NextRequest) {
    try {
        const { user, error: authError, role } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const { id, action, ...updates } = body;

        if (!id) {
            return NextResponse.json({ error: 'Snag ID is required' }, { status: 400 });
        }

        // Get existing snag
        const { data: existing } = await supabaseAdmin
            .from('snags')
            .select('project_id, status')
            .eq('id', id)
            .single();

        if (!existing) {
            return NextResponse.json({ error: 'Snag not found' }, { status: 404 });
        }

        // RBAC: General update permission check (for any non-status action or if specific fields are updated)
        // If action is null/undefined or if specific core fields are being updated, check SNAGS_EDIT
        // RBAC: General update permission check (for any non-status action or if specific fields are updated)
        // If action is null/undefined or if specific core fields are being updated, check SNAGS_EDIT
        const isStatusTransition = ['resolve', 'verify', 'close', 'reopen', 'comment'].includes(action);
        
        // Ensure action 'comment' also requires update permissions
        if (!isStatusTransition || action === 'assign' || action === 'comment') {
            const permResult = await verifyPermission(user.id, PERMISSION_NODES.SNAGS_UPDATE, existing.project_id || undefined);
            if (!permResult.allowed) {
                return NextResponse.json({ error: permResult.message }, { status: 403 });
            }
        }

        const ALLOWED_SNAG_COLUMNS = [
            'description', 'location', 'priority', 'category',
            'assigned_to_user_id', 'due_date', 'photos',
            'resolved_photos', 'resolved_description', 'site_name', 'project_id'
        ];
        const finalUpdates: Record<string, any> = {};
        for (const key of ALLOWED_SNAG_COLUMNS) {
            if (updates[key] !== undefined) {
                finalUpdates[key] = updates[key];
            }
        }

        // Handle Status Transitions with RBAC checks
        if (action === 'assign' && updates.assigned_to_user_id) {
            finalUpdates.status = 'assigned';
        } else if (action === 'resolve') {
            // RBAC: Check snags.resolve permission
            const canResolve = await hasAnyPermission(user.id, [PERMISSION_NODES.SNAGS_RESOLVE, PERMISSION_NODES.SNAGS_VERIFY], existing.project_id);
            if (!canResolve) {
                return NextResponse.json({ error: 'Permission denied: snag.resolve required' }, { status: 403 });
            }
            finalUpdates.status = 'resolved';
            finalUpdates.resolved_at = new Date().toISOString();
            if (updates.resolved_photos) {
                finalUpdates.resolved_photos = updates.resolved_photos;
            }
            if (updates.resolved_description) {
                finalUpdates.resolved_description = updates.resolved_description;
            }
        } else if (action === 'verify') {
            // RBAC: Check snags.verify permission
            const permResult = await verifyPermission(user.id, PERMISSION_NODES.SNAGS_VERIFY, existing.project_id);
            if (!permResult.allowed) {
                return NextResponse.json({ error: permResult.message }, { status: 403 });
            }
            finalUpdates.status = 'verified';
        } else if (action === 'close') {
            // RBAC: Check snags.verify permission (close is a verify-level action)
            const permResult = await verifyPermission(user.id, PERMISSION_NODES.SNAGS_VERIFY, existing.project_id);
            if (!permResult.allowed) {
                return NextResponse.json({ error: permResult.message }, { status: 403 });
            }
            finalUpdates.status = 'closed';
            finalUpdates.closed_at = new Date().toISOString();
        } else if (action === 'reopen') {
            const permResult = await verifyPermission(user.id, PERMISSION_NODES.SNAGS_UPDATE, existing.project_id || undefined);
            if (!permResult.allowed && !user.isAdmin) {
                return NextResponse.json({ error: permResult.message }, { status: 403 });
            }
            finalUpdates.status = 'open';
            finalUpdates.resolved_at = null;
            finalUpdates.closed_at = null;
        } else if (action === 'comment') {
            // No status change, just notification
            const { comment } = body;
            if (!comment) return NextResponse.json({ error: 'Comment is required' }, { status: 400 });

            // CRITICAL FIX: 'comment' is NOT a column in 'snags' table. 
            // We must remove it from finalUpdates to avoid DB error.
            if ('comment' in finalUpdates) delete finalUpdates.comment;
        }

        // Only call update if there are fields to update, otherwise just fetch
        let data, error;
        if (Object.keys(finalUpdates).length > 0) {
            const result = await supabaseAdmin
                .from('snags')
                .update(finalUpdates)
                .eq('id', id)
                .select()
                .single();
            data = result.data;
            error = result.error;
        } else {
            const result = await supabaseAdmin
                .from('snags')
                .select('*')
                .eq('id', id)
                .single();
            data = result.data;
            error = result.error;
        }

        if (error) {
            console.error('Error updating snag:', error);
            return NextResponse.json({ error: 'Failed to update snag' }, { status: 500 });
        }

        // --- NOTIFICATIONS ---
        try {
            const description = updates.description || existing.description || 'Snag update';
            let contextName = existing.site_name || 'General Snag';

            if (existing.project_id) {
                const { data: project } = await supabaseAdmin
                    .from('projects')
                    .select('title, created_by')
                    .eq('id', existing.project_id)
                    .single();
                if (project) contextName = project.title;
            }

            if (action === 'assign' && updates.assigned_to_user_id) {
                await NotificationService.notifySnagAssigned(updates.assigned_to_user_id, description, contextName, id, !!existing.project_id);
            } else if (action === 'resolve') {
                // Notify all stakeholders that snag is resolved
                const { data: projectData } = await supabaseAdmin
                    .from('projects')
                    .select('title')
                    .eq('id', existing.project_id)
                    .single();

                await NotificationService.notifyStakeholders(existing.project_id, user.id, {
                    title: 'Snag Resolved',
                    message: `Snag reported at "${contextName}" in project "${projectData?.title || 'Project'}" has been resolved and is ready for verification.`,
                    type: 'snag_resolved',
                    relatedId: id,
                    relatedType: 'snag'
                });
            }
            else if ((action === 'verify' || action === 'close') && existing.assigned_to_user_id) {
                await NotificationService.notifySnagVerified(existing.assigned_to_user_id, description, contextName, id, !!existing.project_id);
            } else if (action === 'comment') {
                const { comment } = body;
                
                // Get the author's name from the profile for more reliable identification
                const { data: author } = await supabaseAdmin
                    .from('users')
                    .select('full_name')
                    .eq('id', user.id)
                    .single();
                
                const authorName = author?.full_name || user.user_metadata?.full_name || 'Team member';

                await NotificationService.notifyStakeholders(existing.project_id, user.id, {
                    title: 'New Progress Update',
                    message: `Update on "${contextName}" by ${authorName}:\n\n"${comment}"`,
                    type: 'snag_comment',
                    relatedId: id,
                    relatedType: 'snag'
                });
            }
        } catch (notifError) {
            console.error('Error sending snag update notifications:', notifError);
        }

        return NextResponse.json({ snag: data });
    } catch (error) {
        console.error('Unexpected error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
